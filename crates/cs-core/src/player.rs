use serde::{Deserialize, Serialize};

use crate::{
    map::Map,
    math::{cosf, sinf, yaw_radians, Vec3, DT},
    params::{MoveParams, NoiseParams},
    round::Team,
    weapon::Loadout,
};

pub const FORWARD: u16 = 1 << 0;
pub const BACK: u16 = 1 << 1;
pub const LEFT: u16 = 1 << 2;
pub const RIGHT: u16 = 1 << 3;
pub const JUMP: u16 = 1 << 4;
pub const CROUCH: u16 = 1 << 5;
pub const WALK: u16 = 1 << 6;
pub const FIRE: u16 = 1 << 7;
pub const SCOPE: u16 = 1 << 8;
pub const RELOAD: u16 = 1 << 9;
pub const USE: u16 = 1 << 10;
pub const SCAN: u16 = 1 << 11;
pub const VEIL: u16 = 1 << 12;
pub const ANCHOR: u16 = 1 << 13;
pub const BUTTON_MASK: u16 = (1 << 14) - 1;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InputCmd {
    pub seq: u32,
    pub buttons: u16,
    pub yaw: u16,
    pub pitch: i16,
    pub weapon_sel: u8,
    pub view_tick: u32,
}

impl InputCmd {
    pub fn down(self, button: u16) -> bool {
        self.buttons & button != 0
    }

    pub fn pressed(self, button: u16, previous: u16) -> bool {
        self.down(button) && previous & button == 0
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SlotKind {
    Human = 1,
    Bot = 2,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlayerState {
    pub team: Team,
    pub kind: SlotKind,
    pub difficulty: u8,
    pub spawn_index: u8,
    pub position: Vec3,
    pub velocity: Vec3,
    pub yaw: u16,
    pub pitch: i16,
    pub hp: u8,
    pub armor: u8,
    pub money: u16,
    pub grounded: bool,
    pub crouch_ticks: u8,
    pub prev_buttons: u16,
    pub loadout: Loadout,
    pub kills: u8,
    pub deaths: u8,
    pub footstep_distance: f32,
    pub last_noise_level: u8,
    pub ready: bool,
}

impl PlayerState {
    pub fn alive(&self) -> bool {
        self.hp > 0
    }

    fn crouch_fraction(&self, m: &MoveParams) -> f32 {
        f32::from(self.crouch_ticks) / f32::from(m.crouch_ticks)
    }

    pub fn height(&self, m: &MoveParams) -> f32 {
        m.height + (m.crouch_height - m.height) * self.crouch_fraction(m)
    }

    pub fn eye_height(&self, m: &MoveParams) -> f32 {
        m.eye + (m.crouch_eye - m.eye) * self.crouch_fraction(m)
    }

    pub fn eye(&self, m: &MoveParams) -> Vec3 {
        self.position + Vec3::new(0.0, self.eye_height(m), 0.0)
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct StepResult {
    pub distance: f32,
    pub land_speed: f32,
}

/// Adds a tick's travel to the running distance and counts the audible steps.
pub(crate) fn footsteps(
    player: &mut PlayerState,
    cmd: InputCmd,
    distance: f32,
    max_speed: f32,
    noise: &NoiseParams,
) -> u32 {
    let run = player.grounded
        && player.crouch_ticks == 0
        && !cmd.down(WALK | CROUCH)
        && player.velocity.horizontal().length() > max_speed * noise.footstep_speed_frac;
    let mut footsteps = 0;
    if run {
        player.footstep_distance += distance;
        // At most one tick's finite travel contributes to the accumulator.
        while player.footstep_distance >= noise.footstep_distance {
            player.footstep_distance -= noise.footstep_distance;
            footsteps += 1;
            if footsteps == 16 {
                player.footstep_distance %= noise.footstep_distance;
                break;
            }
        }
    }
    footsteps
}

fn accelerate(velocity: &mut Vec3, wish: Vec3, speed: f32, accel: f32) {
    let add = speed - velocity.dot(wish);
    if add > 0.0 {
        *velocity += wish * (accel * speed * DT).min(add);
    }
}

/// Applies facing and movement for one tick. The caller commits prev_buttons
/// after the weapon step so both consumers see the same button edges.
pub fn step(
    player: &mut PlayerState,
    cmd: InputCmd,
    map: &Map,
    m: &MoveParams,
    max_speed: f32,
    locked: bool,
) -> StepResult {
    if !player.alive() {
        return StepResult::default();
    }
    player.yaw = cmd.yaw;
    player.pitch = cmd.pitch;

    if !locked {
        if cmd.down(CROUCH) {
            player.crouch_ticks = player.crouch_ticks.saturating_add(1).min(m.crouch_ticks);
        } else if player.crouch_ticks > 0 {
            player.crouch_ticks -= 1;
            if !map.can_occupy(player.position, m.half_width, player.height(m)) {
                player.crouch_ticks += 1;
            }
        }
    }

    if locked && player.grounded {
        player.velocity = Vec3::ZERO;
        return StepResult::default();
    }

    let yaw = yaw_radians(cmd.yaw);
    let side = f32::from(cmd.down(RIGHT)) - f32::from(cmd.down(LEFT));
    let front = f32::from(cmd.down(FORWARD)) - f32::from(cmd.down(BACK));
    let wish = Vec3::new(
        side * cosf(yaw) - front * sinf(yaw),
        0.0,
        -side * sinf(yaw) - front * cosf(yaw),
    )
    .normalized();
    let wish_speed = max_speed
        * if player.crouch_ticks > 0 {
            m.crouch_mult
        } else if cmd.down(WALK) {
            m.walk_mult
        } else {
            1.0
        };
    let mut horizontal = player.velocity.horizontal();
    let mut vertical = player.velocity.y;
    if player.grounded && cmd.pressed(JUMP, player.prev_buttons) {
        let speed = horizontal.length();
        let cap = max_speed * m.bhop_cap;
        if speed > cap {
            horizontal = horizontal * (cap / speed);
        }
        vertical = m.jump_speed;
    } else if player.grounded {
        let speed = horizontal.length();
        if speed > 0.0 {
            let drop = speed.max(m.stop_speed) * m.friction * DT;
            horizontal = horizontal * ((speed - drop).max(0.0) / speed);
        }
        accelerate(&mut horizontal, wish, wish_speed, m.accel);
        let speed = horizontal.length();
        let cap = max_speed * m.bhop_cap;
        if speed > cap {
            horizontal = horizontal * (cap / speed);
        }
    } else {
        accelerate(
            &mut horizontal,
            wish,
            wish_speed.min(m.air_wish_cap),
            m.air_accel,
        );
    }

    // Evaluate position at the midpoint velocity, then finish the gravity
    // update after collision. This preserves the continuous jump arc.
    let height = player.height(m);
    let previous = player.position;
    player.velocity = if locked { Vec3::ZERO } else { horizontal };
    player.velocity.y = vertical - m.gravity * DT * 0.5;
    let collision = map.move_aabb(
        &mut player.position,
        &mut player.velocity,
        DT,
        m.half_width,
        height,
    );
    player.grounded = collision.grounded;
    if !player.grounded {
        player.velocity.y -= m.gravity * DT * 0.5;
    }
    StepResult {
        distance: (player.position - previous).horizontal().length(),
        land_speed: collision.land_speed,
    }
}
