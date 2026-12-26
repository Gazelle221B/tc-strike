use serde::Serialize;

use crate::{
    math::{cosf, forward, hash32, pitch_radians, sinf, sqrtf, tanf, yaw_radians, Pcg32, Vec3, DT},
    params::{CombatParams, Params, TickTimes, WeaponParams},
    player::{InputCmd, PlayerState, FIRE, RELOAD, SCOPE},
};

pub const BLADE: u8 = 0;
pub const PISTOL: u8 = 1;
pub const LONGBOW: u8 = 4;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Ammo {
    pub mag: u8,
    pub reserve: u8,
}

impl Ammo {
    pub fn full(weapon: &WeaponParams) -> Self {
        Self {
            mag: weapon.magazine,
            reserve: weapon.reserve,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Loadout {
    pub active: u8,
    pub primary: Option<u8>,
    pub primary_ammo: Ammo,
    pub pistol_ammo: Ammo,
    pub fire_cd: u8,
    pub reload_left: u8,
    pub switch_left: u8,
    pub shot_counter: u16,
    /// Ticks since the last gunshot. Blade swings are silent and do not count.
    pub since_shot: u16,
    pub spray: f32,
    pub scoped: bool,
    pub scope_after_bolt: bool,
}

impl Loadout {
    pub fn new(params: &Params) -> Self {
        Self {
            active: PISTOL,
            primary: None,
            primary_ammo: Ammo::default(),
            pistol_ammo: Ammo::full(&params.weapons[usize::from(PISTOL)]),
            fire_cd: 0,
            reload_left: 0,
            switch_left: 0,
            shot_counter: 0,
            since_shot: u16::MAX,
            spray: 0.0,
            scoped: false,
            scope_after_bolt: false,
        }
    }

    pub fn equip_primary(&mut self, weapon: &WeaponParams) {
        self.primary = Some(weapon.id);
        self.primary_ammo = Ammo::full(weapon);
        self.active = weapon.id;
        self.reload_left = 0;
        self.switch_left = 0;
        self.spray = 0.0;
        self.scoped = false;
        self.scope_after_bolt = false;
    }

    fn active_ammo(&mut self) -> &mut Ammo {
        if self.active == PISTOL {
            &mut self.pistol_ammo
        } else {
            &mut self.primary_ammo
        }
    }

    pub fn max_speed(&self, params: &Params) -> f32 {
        let w = &params.weapons[usize::from(self.active)];
        w.move_speed
            * if self.scoped {
                w.scope.as_ref().map_or(1.0, |s| s.move_mult)
            } else {
                1.0
            }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ShotIntent {
    pub slot: u8,
    pub weapon: u8,
    pub origin: Vec3,
    pub direction: Vec3,
    pub view_tick: u32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct WeaponStep {
    pub shot: Option<ShotIntent>,
    pub reload_started: bool,
    pub dry_fire: bool,
}

pub fn recoil_pitch(weapon: &WeaponParams, n: f32) -> f32 {
    (weapon.recoil_v * n.floor().clamp(0.0, f32::from(weapon.recoil_v_cap))).to_radians()
}

pub fn recoil_yaw(weapon: &WeaponParams, n: f32) -> f32 {
    (weapon.recoil_h * sinf(weapon.h_freq * (n.floor() - f32::from(weapon.h_start)).max(0.0)))
        .to_radians()
}

pub fn spread_rad(
    weapon: &WeaponParams,
    combat: &CombatParams,
    speed_ratio: f32,
    crouched: bool,
    grounded: bool,
    scoped: bool,
    spray: f32,
) -> f32 {
    let base = if scoped {
        weapon
            .scope
            .as_ref()
            .map_or(weapon.base_deg, |s| s.base_deg)
    } else {
        weapon.base_deg
    };
    let crouch_mult = if crouched {
        weapon.crouch_spread_mult
    } else {
        1.0
    };
    let speed_frac =
        ((speed_ratio - combat.accuracy_threshold) / combat.accuracy_span).clamp(0.0, 1.0);
    let air = if grounded { 0.0 } else { weapon.air_deg };
    (base * crouch_mult
        + weapon.move_deg * speed_frac
        + air
        + spray.min(f32::from(weapon.spray_cap)) * weapon.spray_grow)
        .to_radians()
}

pub fn player_spread(player: &PlayerState, params: &Params) -> f32 {
    let loadout = &player.loadout;
    spread_rad(
        &params.weapons[usize::from(loadout.active)],
        &params.combat,
        player.velocity.horizontal().length() / loadout.max_speed(params),
        player.crouch_ticks > 0,
        player.grounded,
        loadout.scoped,
        loadout.spray,
    )
}

pub fn shot_direction(
    yaw: f32,
    pitch: f32,
    spread: f32,
    seed: u32,
    slot: u8,
    counter: u16,
) -> Vec3 {
    let mut rng = Pcg32::new(hash32(seed, slot, u32::from(counter)));
    let radius = tanf(spread) * sqrtf(rng.unit());
    let theta = std::f32::consts::TAU * rng.unit();
    let right = Vec3::new(cosf(yaw), 0.0, -sinf(yaw));
    let up = Vec3::new(
        sinf(yaw) * sinf(pitch),
        cosf(pitch),
        cosf(yaw) * sinf(pitch),
    );
    (forward(yaw, pitch) + right * (radius * cosf(theta)) + up * (radius * sinf(theta)))
        .normalized()
}

pub fn step(
    player: &mut PlayerState,
    cmd: InputCmd,
    params: &Params,
    ticks: &TickTimes,
    seed: u32,
    slot: u8,
    can_attack: bool,
) -> WeaponStep {
    let mut result = WeaponStep::default();
    if !player.alive() {
        return result;
    }

    let previous = player.prev_buttons;
    let loadout = &mut player.loadout;
    loadout.fire_cd = loadout.fire_cd.saturating_sub(1);
    loadout.switch_left = loadout.switch_left.saturating_sub(1);
    loadout.since_shot = loadout.since_shot.saturating_add(1);
    let selected = match cmd.weapon_sel {
        1 => loadout.primary,
        2 => Some(PISTOL),
        3 => Some(BLADE),
        _ => None,
    };
    if let Some(id) = selected.filter(|&id| id != loadout.active) {
        loadout.active = id;
        loadout.reload_left = 0;
        loadout.switch_left = ticks.switch;
        loadout.spray = 0.0;
        loadout.scoped = false;
        loadout.scope_after_bolt = false;
    }

    let weapon = &params.weapons[usize::from(loadout.active)];
    if loadout.since_shot >= u16::from(weapon.fire_interval_ticks).saturating_add(ticks.spray_delay)
    {
        loadout.spray = (loadout.spray - params.combat.spray_recovery_per_sec * DT).max(0.0);
    }
    if loadout.reload_left > 0 {
        loadout.reload_left -= 1;
        if loadout.reload_left == 0 {
            let ammo = loadout.active_ammo();
            let transfer = weapon.magazine.saturating_sub(ammo.mag).min(ammo.reserve);
            ammo.mag += transfer;
            ammo.reserve -= transfer;
        }
    }
    if weapon.scope.is_some() && loadout.switch_left == 0 && loadout.reload_left == 0 {
        if loadout.fire_cd == 0 {
            if loadout.scope_after_bolt {
                loadout.scoped = true;
                loadout.scope_after_bolt = false;
            }
            if cmd.pressed(SCOPE, previous) {
                loadout.scoped = !loadout.scoped;
            }
        } else if cmd.pressed(SCOPE, previous) {
            loadout.scope_after_bolt = !loadout.scope_after_bolt;
        }
    }
    if !can_attack || loadout.switch_left != 0 || loadout.reload_left != 0 {
        return result;
    }

    let press_fire = cmd.pressed(FIRE, previous);
    let wants_fire = press_fire || (weapon.automatic && cmd.down(FIRE));
    if weapon.id != BLADE {
        let ammo = *loadout.active_ammo();
        let empty_fire = wants_fire && ammo.mag == 0 && loadout.fire_cd == 0;
        result.dry_fire = empty_fire && press_fire;
        if ammo.mag < weapon.magazine
            && ammo.reserve > 0
            && (cmd.pressed(RELOAD, previous) || empty_fire)
        {
            loadout.reload_left = ticks.reload[usize::from(weapon.id)];
            loadout.scoped = false;
            loadout.scope_after_bolt = false;
            result.reload_started = true;
            return result;
        }
        if ammo.mag == 0 {
            return result;
        }
    }
    if !wants_fire || loadout.fire_cd != 0 {
        return result;
    }

    let spray = loadout.spray;
    let counter = loadout.shot_counter;
    let yaw = yaw_radians(player.yaw) + recoil_yaw(weapon, spray);
    let pitch = pitch_radians(player.pitch) + recoil_pitch(weapon, spray);
    let direction = shot_direction(
        yaw,
        pitch,
        player_spread(player, params),
        seed,
        slot,
        counter,
    );
    let origin = player.eye(&params.movement);
    let loadout = &mut player.loadout;
    if weapon.id != BLADE {
        loadout.active_ammo().mag -= 1;
        loadout.since_shot = 0;
    }
    loadout.shot_counter = loadout.shot_counter.wrapping_add(1);
    loadout.spray += 1.0;
    loadout.fire_cd = weapon.fire_interval_ticks;
    if loadout.scoped {
        loadout.scoped = false;
        loadout.scope_after_bolt = true;
    }
    result.shot = Some(ShotIntent {
        slot,
        weapon: weapon.id,
        origin,
        direction,
        view_tick: cmd.view_tick,
    });
    result
}
