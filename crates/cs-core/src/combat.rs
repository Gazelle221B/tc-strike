use serde::Serialize;

use crate::{
    map::Map,
    math::{sqrtf, Vec3},
    params::{CombatParams, WeaponParams},
    player::PlayerState,
    round::Team,
    weapon::ShotIntent,
};

pub const MAX_SLOTS: usize = 10;
pub const HISTORY_LEN: usize = 16;

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Pose {
    pub position: Vec3,
    pub height: f32,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
struct HistoryFrame {
    tick: Option<u32>,
    poses: [Option<Pose>; MAX_SLOTS],
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct History {
    frames: [HistoryFrame; HISTORY_LEN],
}

impl History {
    pub(crate) fn clear_slot(&mut self, slot: usize) {
        for frame in &mut self.frames {
            frame.poses[slot] = None;
        }
    }
    pub fn record(&mut self, tick: u32, poses: [Option<Pose>; MAX_SLOTS]) {
        self.frames[tick as usize % HISTORY_LEN] = HistoryFrame {
            tick: Some(tick),
            poses,
        };
    }

    pub fn pose(&self, tick: u32, slot: usize) -> Option<Pose> {
        let frame = &self.frames[tick as usize % HISTORY_LEN];
        if frame.tick == Some(tick) {
            *frame.poses.get(slot)?
        } else {
            None
        }
    }
}

pub fn rewind_ticks(current: u32, view_tick: u32, max_rewind: u32) -> u32 {
    let elapsed = current.wrapping_sub(view_tick);
    if elapsed <= i32::MAX as u32 {
        elapsed.min(max_rewind.min(13))
    } else {
        0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitPart {
    Body,
    Head,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hit {
    pub slot: u8,
    pub part: HitPart,
    pub distance: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RayResult {
    pub impact: Vec3,
    pub hit: Option<Hit>,
}

pub fn ray_sphere(origin: Vec3, direction: Vec3, center: Vec3, radius: f32) -> Option<f32> {
    let offset = origin - center;
    let c = offset.dot(offset) - radius * radius;
    if c <= 0.0 {
        return Some(0.0);
    }
    let a = direction.dot(direction);
    let b = offset.dot(direction);
    let discriminant = b * b - a * c;
    if a <= 0.0 || b >= 0.0 || discriminant < 0.0 {
        return None;
    }
    Some((-b - sqrtf(discriminant)) / a)
}

pub fn ray_capsule(
    origin: Vec3,
    direction: Vec3,
    low: Vec3,
    high: Vec3,
    radius: f32,
) -> Option<f32> {
    let offset = (origin - low).horizontal();
    let horizontal = direction.horizontal();
    let a = horizontal.dot(horizontal);
    let b = offset.dot(horizontal);
    let c = offset.dot(offset) - radius * radius;
    let mut cylinder: Option<f32> = None;
    if c <= 0.0 && (low.y..=high.y).contains(&origin.y) {
        cylinder = Some(0.0);
    } else if a > 0.0 {
        let discriminant = b * b - a * c;
        if discriminant >= 0.0 {
            let root = sqrtf(discriminant);
            cylinder = [(-b - root) / a, (-b + root) / a]
                .into_iter()
                .find(|&t| t >= 0.0 && (low.y..=high.y).contains(&(origin.y + t * direction.y)));
        }
    }

    [
        cylinder,
        ray_sphere(origin, direction, low, radius),
        ray_sphere(origin, direction, high, radius),
    ]
    .into_iter()
    .flatten()
    .min_by(f32::total_cmp)
}

pub fn trace(
    map: &Map,
    shot: ShotIntent,
    weapon: &WeaponParams,
    combat: &CombatParams,
    shooter_team: Team,
    targets: impl IntoIterator<Item = (u8, Team, Pose)>,
) -> RayResult {
    let wall = map.raycast(shot.origin, shot.direction, weapon.range);
    let valid =
        |distance: &f32| *distance <= weapon.range && wall.is_none_or(|wall| *distance < wall);
    let mut closest = None::<Hit>;
    for (slot, team, pose) in targets {
        if team == shooter_team || slot == shot.slot {
            continue;
        }
        let head = pose.position + Vec3::new(0.0, pose.height - combat.head_offset, 0.0);
        let low = pose.position + Vec3::new(0.0, combat.body_radius, 0.0);
        let high = pose.position + Vec3::new(0.0, pose.height - combat.body_top_offset, 0.0);
        let hit = ray_sphere(shot.origin, shot.direction, head, combat.head_radius)
            .filter(valid)
            .map(|t| (t, HitPart::Head))
            .or_else(|| {
                ray_capsule(shot.origin, shot.direction, low, high, combat.body_radius)
                    .filter(valid)
                    .map(|t| (t, HitPart::Body))
            });
        if let Some((distance, part)) = hit {
            if closest.is_none_or(|current| distance < current.distance) {
                closest = Some(Hit {
                    slot,
                    part,
                    distance,
                });
            }
        }
    }
    let distance = closest.map_or_else(|| wall.unwrap_or(weapon.range), |hit| hit.distance);
    RayResult {
        impact: shot.origin + shot.direction * distance,
        hit: closest,
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Damage {
    pub hp: u16,
    pub armor: u16,
}

pub fn damage(weapon: &WeaponParams, part: HitPart, distance: f32, armor: u8) -> Damage {
    let raw = weapon.damage
        * libm::powf(weapon.range_decay, distance / 10.0)
        * if part == HitPart::Head {
            weapon.head_multiplier
        } else {
            1.0
        };
    if armor == 0 {
        return Damage {
            hp: libm::roundf(raw) as u16,
            armor: 0,
        };
    }
    let hp = libm::roundf(raw * weapon.armor_penetration);
    Damage {
        hp: hp as u16,
        armor: libm::roundf((raw - hp).max(0.0) * 0.5) as u16,
    }
}

pub fn apply_damage(player: &mut PlayerState, damage: Damage) {
    player.hp = u16::from(player.hp).saturating_sub(damage.hp) as u8;
    player.armor = u16::from(player.armor).saturating_sub(damage.armor) as u8;
}
