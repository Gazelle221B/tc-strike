//! Round utility: scan (reconnaissance), veil (smoke) and anchor (proximity
//! sensor). Geometry and timing live here; `World` owns input, combat and events.

use serde::Serialize;

use crate::{
    combat::{ray_sphere, MAX_SLOTS},
    map::Map,
    math::{forward, pitch_radians, tanf, yaw_radians, Vec3, HZ},
    params::Params,
    player::{InputCmd, PlayerState, ANCHOR, SCAN, VEIL},
    round::Team,
    wire::{self, EventKind},
};

pub const SCAN_RANGE: f32 = 10.0;
pub const SCAN_RADIUS: f32 = 7.0;
pub const SCAN_TICKS: u32 = 3 * HZ;
/// Each pulse leaves the device once per second and takes 0.75 s to reach the rim.
pub const SCAN_PULSE_TICKS: u32 = HZ;
pub const SCAN_SWEEP_TICKS: u32 = 48;
/// A shot this recent is loud enough for a pulse to pick up.
pub const SCAN_ATTACK_TICKS: u16 = 16;
pub const VEIL_RANGE: f32 = 8.0;
pub const VEIL_RADIUS: f32 = 2.6;
pub const VEIL_HEIGHT: f32 = 1.25;
pub const VEIL_TICKS: u32 = 6 * HZ;
pub const ANCHOR_RANGE: f32 = 2.0;
pub const ANCHOR_RADIUS: f32 = 4.5;
pub const ANCHOR_HEIGHT: f32 = 0.2;
pub const ANCHOR_HIT_RADIUS: f32 = 0.22;
pub const ANCHOR_ARM_TICKS: u32 = HZ / 2;
pub const ANCHOR_REPEAT_TICKS: u32 = 3 * HZ / 2;

const PLACE_STEP: f32 = 0.25;
const PLACE_NEAREST: f32 = 0.5;

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Gadget {
    Scan = 0,
    Veil = 1,
    Anchor = 2,
}

impl Gadget {
    pub const ALL: [Self; 3] = [Self::Scan, Self::Veil, Self::Anchor];

    pub fn button(self) -> u16 {
        match self {
            Self::Scan => SCAN,
            Self::Veil => VEIL,
            Self::Anchor => ANCHOR,
        }
    }

    pub fn event(self) -> EventKind {
        match self {
            Self::Scan => EventKind::Scan,
            Self::Veil => EventKind::Veil,
            Self::Anchor => EventKind::Anchor,
        }
    }

    /// Resting center, or None when no visible, clear floor lies along the aim.
    /// Looking down shortens a scan or veil throw; an anchor is set by hand.
    pub fn place(self, map: &Map, eye: Vec3, yaw: u16, pitch: i16) -> Option<Vec3> {
        let (range, height, clearance, headroom) = match self {
            Self::Scan => (SCAN_RANGE, 0.35, 0.25, 0.5),
            Self::Veil => (VEIL_RANGE, VEIL_HEIGHT, 0.5, 1.75),
            Self::Anchor => (ANCHOR_RANGE, ANCHOR_HEIGHT, 0.2, 0.4),
        };
        let pitch = pitch_radians(pitch);
        let reach = if self != Self::Anchor && pitch < 0.0 {
            range.min(eye.y / tanf(-pitch)).max(PLACE_NEAREST)
        } else {
            range
        };
        let ahead = forward(yaw_radians(yaw), 0.0);
        let steps = ((reach - PLACE_NEAREST) / PLACE_STEP) as u32;
        (0..=steps).find_map(|step| {
            let floor = eye.horizontal() + ahead * (reach - PLACE_STEP * step as f32);
            // Clients only see centimeters, so authority rests on the same point.
            let center = wire::from_cm(wire::to_cm(floor + Vec3::new(0.0, height, 0.0)));
            (map.can_occupy(center.horizontal(), clearance, headroom) && map.los(eye, center))
                .then_some(center)
        })
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Device {
    pub kind: Gadget,
    pub owner: u8,
    /// Kept with the device: the owner's slot can change hands mid-round.
    pub team: Team,
    pub center: Vec3,
    pub tick: u32,
    /// Destroyer (NONE when withdrawn with its owner) and tick.
    pub ended: Option<(u8, u32)>,
    /// Per target: last evaluated pulse of a scan, last alert tick of an anchor.
    marks: [Option<u32>; MAX_SLOTS],
}

impl Device {
    pub fn active(&self, tick: u32) -> bool {
        let age = tick.wrapping_sub(self.tick);
        self.ended.is_none()
            && match self.kind {
                Gadget::Scan => age < SCAN_TICKS,
                Gadget::Veil => age < VEIL_TICKS,
                Gadget::Anchor => true,
            }
    }

    fn obscures(&self, from: Vec3, to: Vec3) -> bool {
        let path = to - from;
        let length = path.dot(path);
        let nearest = if length > 0.0 {
            ((self.center - from).dot(path) / length).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (from + path * nearest - self.center).length() < VEIL_RADIUS
    }

    /// Whether this tick's reading picks up the target.
    fn detects(
        &mut self,
        tick: u32,
        map: &Map,
        params: &Params,
        slot: usize,
        p: &PlayerState,
    ) -> bool {
        let m = &params.movement;
        let distance = (p.position - self.center).length();
        let quick = p.velocity.horizontal().length() > quick_speed(params) || !p.grounded;
        let exposed = || {
            let body = p.position + Vec3::new(0.0, p.height(m) * 0.6, 0.0);
            map.los(self.center, body) || map.los(self.center, p.eye(m))
        };
        let age = tick.wrapping_sub(self.tick);
        match self.kind {
            Gadget::Veil => false,
            Gadget::Scan => {
                let (pulse, phase) = (age / SCAN_PULSE_TICKS, age % SCAN_PULSE_TICKS);
                let front = SCAN_RADIUS * (phase + 1) as f32 / SCAN_SWEEP_TICKS as f32;
                if phase >= SCAN_SWEEP_TICKS || distance > front || self.marks[slot] == Some(pulse)
                {
                    return false;
                }
                let found = (quick || p.loadout.since_shot < SCAN_ATTACK_TICKS) && exposed();
                // The front passes everyone once, so freezing in time is a counter.
                self.marks[slot] = Some(pulse);
                found
            }
            Gadget::Anchor => {
                let found = age >= ANCHOR_ARM_TICKS
                    && distance <= ANCHOR_RADIUS
                    && quick
                    && self.marks[slot]
                        .is_none_or(|last| tick.wrapping_sub(last) >= ANCHOR_REPEAT_TICKS)
                    && exposed();
                if found {
                    self.marks[slot] = Some(tick);
                }
                found
            }
        }
    }
}

/// Just above the fastest walk, independent of the weapon in hand. Speed rather
/// than the walk button decides, so tapping walk mid-sprint does not hide a run.
fn quick_speed(params: &Params) -> f32 {
    let fastest = params
        .weapons
        .iter()
        .map(|w| w.move_speed)
        .fold(0.0, f32::max);
    fastest * params.movement.walk_mult * 1.05
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Tactics {
    enabled: bool,
    /// Spent gadgets per slot. Bound to the slot, not its occupant, until buy time.
    spent: [u8; MAX_SLOTS],
    devices: Vec<Device>,
}

impl Tactics {
    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub(crate) fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
    }

    pub(crate) fn reset(&mut self) {
        *self = Self {
            enabled: self.enabled,
            ..Self::default()
        };
    }

    pub fn devices(&self) -> &[Device] {
        &self.devices
    }

    pub fn active(&self, tick: u32) -> impl Iterator<Item = &Device> {
        self.devices.iter().filter(move |d| d.active(tick))
    }

    pub fn available(&self, slot: u8, kind: Gadget) -> bool {
        self.enabled && self.spent[usize::from(slot)] & (1 << kind as u8) == 0
    }

    /// The one gadget requested by this tick's button edges.
    pub(crate) fn requested(&self, slot: u8, input: InputCmd, previous: u16) -> Option<Gadget> {
        Gadget::ALL
            .into_iter()
            .find(|&kind| input.pressed(kind.button(), previous) && self.available(slot, kind))
    }

    pub(crate) fn deploy(&mut self, kind: Gadget, owner: u8, team: Team, center: Vec3, tick: u32) {
        self.spent[usize::from(owner)] |= 1 << kind as u8;
        self.devices.push(Device {
            kind,
            owner,
            team,
            center,
            tick,
            ended: None,
            marks: [None; MAX_SLOTS],
        });
    }

    pub fn obscured(&self, from: Vec3, to: Vec3, tick: u32) -> bool {
        self.active(tick)
            .any(|d| d.kind == Gadget::Veil && d.obscures(from, to))
    }

    /// (owner, target) pairs found this tick, in device and slot order.
    pub(crate) fn detect(
        &mut self,
        tick: u32,
        map: &Map,
        params: &Params,
        players: &[Option<PlayerState>; MAX_SLOTS],
    ) -> Vec<(u8, u8)> {
        let mut found = Vec::new();
        for device in self.devices.iter_mut().filter(|d| d.active(tick)) {
            for (slot, player) in players.iter().enumerate() {
                if let Some(p) = player
                    .as_ref()
                    .filter(|p| p.alive() && p.team != device.team)
                {
                    if device.detects(tick, map, params, slot, p) {
                        found.push((device.owner, slot as u8));
                    }
                }
            }
        }
        found
    }

    /// Destroys enemy anchors along a shot that travelled `reach` metres.
    pub(crate) fn strike(
        &mut self,
        shooter: u8,
        team: Team,
        ray: (Vec3, Vec3, f32),
        tick: u32,
    ) -> Vec<(u8, Vec3)> {
        let (origin, direction, reach) = ray;
        self.devices
            .iter_mut()
            .filter(|d| {
                d.kind == Gadget::Anchor
                    && d.team != team
                    && d.active(tick)
                    && ray_sphere(origin, direction, d.center, ANCHOR_HIT_RADIUS)
                        .is_some_and(|distance| distance <= reach)
            })
            .map(|d| {
                d.ended = Some((shooter, tick));
                (d.owner, d.center)
            })
            .collect()
    }

    /// Withdraws sensors whose owner left or changed sides; their intel would
    /// otherwise go to the wrong team. Neutral smoke and spent charges remain.
    pub(crate) fn withdraw(&mut self, slot: u8, tick: u32) -> Vec<Vec3> {
        let mut anchors = Vec::new();
        for device in &mut self.devices {
            device.marks[usize::from(slot)] = None;
            if device.owner == slot && device.kind != Gadget::Veil && device.active(tick) {
                device.ended = Some((wire::NONE, tick));
                if device.kind == Gadget::Anchor {
                    anchors.push(device.center);
                }
            }
        }
        anchors
    }
}
