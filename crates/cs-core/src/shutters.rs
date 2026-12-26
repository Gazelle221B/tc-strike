//! Breakable firing shutters: a slot through a solid that opens after two
//! firearm impacts. The solid keeps blocking movement; only rays use the slot.

use serde::Serialize;

use crate::{
    map::{Aabb, Map, Solid},
    math::Vec3,
};

/// Bounded by the two bits per shutter in the snapshot header.
pub const MAX_SHUTTERS: usize = 2;
pub const SHUTTER_SHIFT: u8 = 2;
/// Impacts that open a shutter, and the value of an open one.
pub const OPEN: u8 = 2;
/// Lower than a crouched player.
const HEIGHT: f32 = 1.0;
const TOLERANCE: f32 = 0.001;

/// Impacts taken by each shutter in map order: 0 intact, 1 cracked, 2 open.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ShutterState([u8; MAX_SHUTTERS]);

impl ShutterState {
    /// None when a shutter holds the unused fourth value. Other bits are ignored.
    pub fn from_flags(flags: u8) -> Option<Self> {
        let hits = std::array::from_fn(|i| flags >> (SHUTTER_SHIFT + 2 * i as u8) & 3);
        hits.iter().all(|&hits| hits <= OPEN).then_some(Self(hits))
    }

    pub fn flags(self) -> u8 {
        (0..).zip(self.0).fold(0, |flags, (i, hits)| {
            flags | hits << (SHUTTER_SHIFT + 2 * i)
        })
    }

    pub fn get(self, index: usize) -> u8 {
        self.0[index]
    }

    /// Whether every shutter past the first `count` is untouched.
    pub fn fits(self, count: usize) -> bool {
        self.0.iter().skip(count).all(|&hits| hits == 0)
    }

    pub(crate) fn hit(&mut self, index: usize) {
        self.0[index] = (self.0[index] + 1).min(OPEN);
    }
}

/// The first hit on what remains of `solid` around the slot.
fn frame_ray(solid: Aabb, slot: Aabb, origin: Vec3, direction: Vec3, limit: f32) -> Option<f32> {
    let (mut below, mut above, mut left, mut right) = (solid, solid, solid, solid);
    below.max.y = slot.min.y;
    above.min.y = slot.max.y;
    left.max.x = slot.min.x;
    right.min.x = slot.max.x;
    [below, above, left, right]
        .into_iter()
        .filter_map(|part| part.ray(origin, direction, limit))
        .min_by(f32::total_cmp)
}

impl Map {
    pub(crate) fn validate_shutters(&self) -> Result<(), String> {
        if self.shutters.len() > MAX_SHUTTERS {
            return Err(format!("more than {MAX_SHUTTERS} shutters"));
        }
        for (i, Solid { id, bounds: slot }) in self.shutters.iter().enumerate() {
            let fits = |Aabb { min, max }: Aabb| {
                slot.min.z == min.z
                    && slot.max.z == max.z
                    && min.x < slot.min.x
                    && slot.min.x < slot.max.x
                    && slot.max.x < max.x
                    && min.y < slot.min.y
                    && slot.max.y < max.y
                    && (slot.max.y - slot.min.y - HEIGHT).abs() <= TOLERANCE
                    && (slot.min.x + slot.max.x - min.x - max.x).abs() <= TOLERANCE
            };
            let unique = self.shutters[..i].iter().all(|other| other.id != *id);
            let framed = self.solids.iter().any(|s| s.id == *id && fits(s.bounds));
            let clear = self
                .solids
                .iter()
                .all(|s| s.id == *id || !s.bounds.overlaps(*slot));
            if !(unique && framed && clear) {
                return Err(format!("invalid shutter {id}"));
            }
        }
        Ok(())
    }

    /// Distance to `solid`, already hit at `distance`, once open slots count.
    pub(crate) fn past_openings(
        &self,
        solid: &Solid,
        distance: f32,
        origin: Vec3,
        direction: Vec3,
        limit: f32,
    ) -> Option<f32> {
        let opening = self
            .shutters
            .iter()
            .zip(self.shutter_state.0)
            .find(|(shutter, hits)| *hits == OPEN && shutter.id == solid.id);
        match opening {
            Some((slot, _)) => frame_ray(solid.bounds, slot.bounds, origin, direction, limit),
            None => Some(distance),
        }
    }

    /// The closed shutter that stops this ray, if one does. The frame test is the
    /// same one that applies after opening, so whatever breaks a shutter fits it.
    pub(crate) fn struck_shutter(
        &self,
        origin: Vec3,
        direction: Vec3,
        range: f32,
    ) -> Option<usize> {
        let wall = self.raycast(origin, direction, range)?;
        self.shutters.iter().enumerate().position(|(i, slot)| {
            self.shutter_state.get(i) < OPEN
                && self.solids.iter().any(|solid| {
                    solid.id == slot.id
                        && solid.bounds.ray(origin, direction, range) == Some(wall)
                        && frame_ray(solid.bounds, slot.bounds, origin, direction, range)
                            .is_none_or(|edge| edge > wall)
                })
        })
    }

    pub fn shutter_state(&self) -> ShutterState {
        self.shutter_state
    }

    pub(crate) fn set_shutter_state(&mut self, state: ShutterState) {
        self.shutter_state = state;
    }
}
