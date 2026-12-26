use std::collections::{HashSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::{math::Vec3, shutters::ShutterState};

pub const DE_MIST_JSON: &str = include_str!("../maps/de_mist.json");

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Map {
    pub name: String,
    pub display_name: String,
    pub bounds: [f32; 4],
    pub solids: Vec<Solid>,
    /// Breakable slots, each cut through the solid with the same id.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shutters: Vec<Solid>,
    /// Round state kept here so that every ray agrees on what is open.
    #[serde(skip)]
    pub(crate) shutter_state: ShutterState,
    pub sites: [Site; 2],
    pub spawns: Spawns,
    pub waypoints: Vec<Waypoint>,
    pub defense: Vec<DefensePosition>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Solid {
    pub id: String,
    #[serde(flatten)]
    pub bounds: Aabb,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct Aabb {
    pub min: Vec3,
    pub max: Vec3,
}

impl Aabb {
    pub fn player(feet: Vec3, half_width: f32, height: f32) -> Self {
        Self {
            min: feet - Vec3::new(half_width, 0.0, half_width),
            max: feet + Vec3::new(half_width, height, half_width),
        }
    }

    pub fn overlaps(self, other: Self) -> bool {
        self.min.x < other.max.x
            && self.max.x > other.min.x
            && self.min.y < other.max.y
            && self.max.y > other.min.y
            && self.min.z < other.max.z
            && self.max.z > other.min.z
    }

    pub fn ray(self, origin: Vec3, direction: Vec3, limit: f32) -> Option<f32> {
        let mut near: f32 = 0.0;
        let mut far = limit;
        for (origin, direction, min, max) in [
            (origin.x, direction.x, self.min.x, self.max.x),
            (origin.y, direction.y, self.min.y, self.max.y),
            (origin.z, direction.z, self.min.z, self.max.z),
        ] {
            if direction == 0.0 {
                if origin < min || origin > max {
                    return None;
                }
                continue;
            }
            let t1 = (min - origin) / direction;
            let t2 = (max - origin) / direction;
            near = near.max(t1.min(t2));
            far = far.min(t1.max(t2));
            if near > far {
                return None;
            }
        }
        (near <= far).then_some(near)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Site {
    pub id: String,
    pub bounds: [f32; 4],
    pub waypoint: String,
}

impl Site {
    pub fn contains(&self, feet: Vec3) -> bool {
        contains_xz(self.bounds, feet, 0.0)
    }

    pub fn center(&self) -> Vec3 {
        let [west, east, north, south] = self.bounds;
        Vec3::new((west + east) * 0.5, 0.0, (north + south) * 0.5)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spawns {
    pub atk: [[f32; 2]; 5],
    pub def: [[f32; 2]; 5],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Waypoint {
    pub id: String,
    pub x: f32,
    pub z: f32,
    pub neighbors: Vec<String>,
}

impl Waypoint {
    pub fn position(&self) -> Vec3 {
        Vec3::new(self.x, 0.0, self.z)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DefensePosition {
    pub waypoint: String,
    pub position: Vec3,
    pub yaw_deg: f32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct MovementResult {
    pub grounded: bool,
    pub land_speed: f32,
}

fn contains_xz([west, east, north, south]: [f32; 4], position: Vec3, pad: f32) -> bool {
    (west + pad..=east - pad).contains(&position.x)
        && (north + pad..=south - pad).contains(&position.z)
}

fn before_face(face: f32, offset: f32) -> f32 {
    let center = face - offset;
    if center + offset > face {
        center.next_down()
    } else {
        center
    }
}

fn after_face(face: f32, offset: f32) -> f32 {
    let center = face - offset;
    if center + offset < face {
        center.next_up()
    } else {
        center
    }
}

fn valid_bounds([west, east, north, south]: [f32; 4]) -> bool {
    [west, east, north, south]
        .iter()
        .all(|value| (-327.0..=327.0).contains(value))
        && west < east
        && north < south
}

impl Map {
    pub fn from_json(json: &str) -> Result<Self, String> {
        let map: Self = serde_json::from_str(json).map_err(|error| error.to_string())?;
        map.validate()?;
        Ok(map)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.name.trim().is_empty() || !valid_bounds(self.bounds) {
            return Err("invalid map name or bounds".into());
        }
        let mut ids = HashSet::new();
        for Solid {
            id,
            bounds: Aabb { min, max },
        } in &self.solids
        {
            if id.is_empty()
                || !ids.insert(id)
                || !min.finite()
                || !max.finite()
                || min.x >= max.x
                || min.y >= max.y
                || min.z >= max.z
                || min.y < 0.0
                || max.y > 327.0
            {
                return Err(format!("invalid solid {id}"));
            }
        }
        self.validate_shutters()?;
        ids.clear();
        for waypoint in &self.waypoints {
            if waypoint.id.is_empty()
                || !ids.insert(&waypoint.id)
                || !self.position_valid(waypoint.position())
            {
                return Err(format!("invalid waypoint {}", waypoint.id));
            }
        }
        for waypoint in &self.waypoints {
            let mut neighbors = HashSet::new();
            for neighbor in &waypoint.neighbors {
                if *neighbor == waypoint.id
                    || !neighbors.insert(neighbor)
                    || self
                        .waypoint(neighbor)
                        .is_none_or(|other| !other.neighbors.contains(&waypoint.id))
                {
                    return Err(format!("invalid edge {} to {neighbor}", waypoint.id));
                }
            }
        }
        for (site, expected) in self.sites.iter().zip(["A", "B"]) {
            let [west, east, north, south] = site.bounds;
            if site.id != expected
                || !valid_bounds(site.bounds)
                || !self.position_valid(Vec3::new(west, 0.0, north))
                || !self.position_valid(Vec3::new(east, 0.0, south))
                || self
                    .waypoint(&site.waypoint)
                    .is_none_or(|point| !site.contains(point.position()))
            {
                return Err(format!("invalid bomb site {}", site.id));
            }
        }
        if self
            .spawns
            .atk
            .iter()
            .chain(&self.spawns.def)
            .any(|&[x, z]| !self.position_valid(Vec3::new(x, 0.0, z)))
            || self.defense.iter().any(|d| {
                !self.position_valid(d.position)
                    || !d.yaw_deg.is_finite()
                    || self.waypoint(&d.waypoint).is_none()
            })
        {
            return Err("invalid spawn or defense position".into());
        }
        Ok(())
    }

    pub fn position_valid(&self, position: Vec3) -> bool {
        position.finite()
            && (0.0..=327.0).contains(&position.y)
            && contains_xz(self.bounds, position, 0.0)
    }

    pub fn can_occupy(&self, feet: Vec3, half_width: f32, height: f32) -> bool {
        self.position_valid(feet)
            && contains_xz(self.bounds, feet, half_width)
            && self.solids.iter().all(|solid| {
                !solid
                    .bounds
                    .overlaps(Aabb::player(feet, half_width, height))
            })
    }

    pub fn site_at(&self, position: Vec3) -> Option<&Site> {
        self.sites.iter().find(|site| site.contains(position))
    }

    pub fn raycast(&self, origin: Vec3, direction: Vec3, limit: f32) -> Option<f32> {
        if !origin.finite() || !direction.finite() || limit.is_nan() || limit < 0.0 {
            return None;
        }
        let floor = if direction.y < 0.0 {
            -origin.y / direction.y
        } else {
            f32::INFINITY
        };
        let mut hit = (floor.is_finite() && (0.0..=limit).contains(&floor)).then_some(floor);
        for solid in &self.solids {
            let limit = hit.unwrap_or(limit);
            if let Some(distance) = solid.bounds.ray(origin, direction, limit) {
                hit = self
                    .past_openings(solid, distance, origin, direction, limit)
                    .or(hit);
            }
        }
        hit
    }

    pub fn los(&self, from: Vec3, to: Vec3) -> bool {
        from.finite() && to.finite() && self.raycast(from, to - from, 1.0).is_none_or(|t| t >= 1.0)
    }

    pub fn move_aabb(
        &self,
        feet: &mut Vec3,
        velocity: &mut Vec3,
        dt: f32,
        width: f32,
        height: f32,
    ) -> MovementResult {
        let [west, east, north, south] = self.bounds;
        let mut position: [f32; 3] = (*feet).into();
        let mut speed: [f32; 3] = (*velocity).into();
        let mut result = MovementResult::default();
        let offsets_min = [-width, 0.0, -width];
        let offsets_max = [width, height, width];
        let lower = [after_face(west, -width), 0.0, after_face(north, -width)];
        let upper = [
            before_face(east, width),
            f32::INFINITY,
            before_face(south, width),
        ];
        for axis in [0, 2, 1] {
            let start = position[axis];
            let target = start + speed[axis] * dt;
            let mut end = target.clamp(lower[axis], upper[axis]);
            let mut collided = end != target || (axis == 1 && target == 0.0 && speed[axis] < 0.0);
            for solid in &self.solids {
                let min: [f32; 3] = solid.bounds.min.into();
                let max: [f32; 3] = solid.bounds.max.into();
                if !(0..3).filter(|&other| other != axis).all(|other| {
                    position[other] > min[other] - offsets_max[other]
                        && position[other] < max[other] - offsets_min[other]
                }) {
                    continue;
                }
                let near = before_face(min[axis], offsets_max[axis]);
                let far = after_face(max[axis], offsets_min[axis]);
                if speed[axis] > 0.0 && start <= near && end >= near {
                    end = near;
                    collided = true;
                } else if speed[axis] < 0.0 && start >= far && end <= far {
                    end = far;
                    collided = true;
                }
            }
            position[axis] = end;
            if collided {
                if axis == 1 && speed[axis] < 0.0 {
                    result.grounded = true;
                    result.land_speed = -speed[axis];
                }
                speed[axis] = 0.0;
            }
        }
        *feet = position.into();
        *velocity = speed.into();
        result
    }

    pub fn waypoint(&self, id: &str) -> Option<&Waypoint> {
        self.waypoints.iter().find(|point| point.id == id)
    }

    pub fn walkable_segment(&self, from: Vec3, to: Vec3, width: f32, height: f32) -> bool {
        self.can_occupy(from, width, height)
            && self.can_occupy(to, width, height)
            && from.y == to.y
            && self.solids.iter().all(|solid| {
                let Aabb { min, max } = solid.bounds;
                if from.y >= max.y || from.y + height <= min.y {
                    return true;
                }
                let pad = Vec3::new(width, 0.0, width);
                let expanded = Aabb {
                    min: min - pad,
                    max: max + pad,
                };
                expanded.ray(from, to - from, 1.0).is_none()
            })
    }

    pub fn path(&self, start: &str, goal: &str) -> Option<Vec<&Waypoint>> {
        let start = self.waypoints.iter().position(|point| point.id == start)?;
        let goal = self.waypoints.iter().position(|point| point.id == goal)?;
        let mut previous = vec![None; self.waypoints.len()];
        previous[start] = Some(start);
        let mut queue = VecDeque::from([start]);
        while let Some(current) = queue.pop_front() {
            if current == goal {
                let mut path = vec![&self.waypoints[current]];
                let mut index = current;
                while index != start {
                    index = previous[index]?;
                    path.push(&self.waypoints[index]);
                }
                path.reverse();
                return Some(path);
            }
            for neighbor in &self.waypoints[current].neighbors {
                let next = self
                    .waypoints
                    .iter()
                    .position(|point| point.id == *neighbor)?;
                if previous[next].is_none() {
                    previous[next] = Some(current);
                    queue.push_back(next);
                }
            }
        }
        None
    }
}

impl Default for Map {
    fn default() -> Self {
        Self::from_json(DE_MIST_JSON).expect("embedded map is valid")
    }
}
