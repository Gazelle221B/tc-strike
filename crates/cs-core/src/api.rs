use wasm_bindgen::prelude::*;

use crate::{map::Map, math::Vec3, replica::Replica, shutters::ShutterState, wire, world::World};

/// Independent ray geometry for recorded views. No host or replica is involved.
#[wasm_bindgen]
pub struct PlaybackMap {
    map: Map,
}

#[wasm_bindgen]
impl PlaybackMap {
    #[wasm_bindgen(constructor)]
    pub fn new(map_json: &str) -> Result<PlaybackMap, JsError> {
        let map = Map::from_json(map_json).map_err(|error| JsError::new(&error))?;
        Ok(Self { map })
    }

    pub fn set_shutters(&mut self, flags: u8) -> bool {
        let Some(state) = ShutterState::from_flags(flags) else {
            return false;
        };
        if !state.fits(self.map.shutters.len()) {
            return false;
        }
        self.map.set_shutter_state(state);
        true
    }

    pub fn los(&self, ax: f32, ay: f32, az: f32, bx: f32, by: f32, bz: f32) -> bool {
        self.map.los(Vec3::new(ax, ay, az), Vec3::new(bx, by, bz))
    }
}

enum Role {
    Host(Box<World>),
    Client(Box<Replica>),
}

#[wasm_bindgen]
pub struct Game {
    role: Role,
}

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(constructor)]
    pub fn new(params_json: &str, map_json: &str, seed: u32, role: u8) -> Result<Game, JsError> {
        let role = match role {
            0 => World::new(params_json, map_json, seed)
                .map(Box::new)
                .map(Role::Host),
            1 => Replica::new(params_json, map_json, seed)
                .map(Box::new)
                .map(Role::Client),
            _ => return Err(JsError::new("Unknown game role")),
        }
        .map_err(|error| JsError::new(&error))?;
        Ok(Self { role })
    }

    pub fn layout_json() -> String {
        wire::layout_json()
    }

    pub fn content_hash(&self) -> u32 {
        match &self.role {
            Role::Host(world) => world.content_hash(),
            Role::Client(replica) => replica.content_hash(),
        }
    }

    pub fn set_solo(&mut self, solo: bool) -> bool {
        match &mut self.role {
            Role::Host(world) => world.set_solo(solo),
            Role::Client(_) => false,
        }
    }

    /// Enables scan, veil and anchor. Accepted by a host during buy time only.
    pub fn set_operations(&mut self, enabled: bool) -> bool {
        match &mut self.role {
            Role::Host(world) => world.set_operations(enabled),
            Role::Client(_) => false,
        }
    }

    /// Events describing every gadget deployed this round, for late joiners.
    pub fn operations(&self) -> Vec<u8> {
        match &self.role {
            Role::Host(world) => world.operations(),
            Role::Client(_) => Vec::new(),
        }
    }

    pub fn set_slot(&mut self, slot: u8, team: u8, kind: u8, difficulty: u8) -> bool {
        match &mut self.role {
            Role::Host(world) => world.set_slot(slot, team, kind, difficulty),
            Role::Client(_) => false,
        }
    }

    pub fn push_input(&mut self, slot: u8, packet: &[u8]) -> bool {
        match &mut self.role {
            Role::Host(world) => world.push_input(slot, packet),
            Role::Client(_) => false,
        }
    }

    pub fn command(&mut self, slot: u8, kind: u8, arg: u8) -> bool {
        match &mut self.role {
            Role::Host(world) => world.command(slot, kind, arg),
            Role::Client(_) => false,
        }
    }

    pub fn flush_buy_commands(&mut self) {
        if let Role::Host(world) = &mut self.role {
            world.flush_buy_commands();
        }
    }

    pub fn take_events(&mut self) -> Vec<u8> {
        match &mut self.role {
            Role::Host(world) => world.take_events(),
            Role::Client(_) => Vec::new(),
        }
    }

    pub fn snapshot(&mut self, for_slot: u8) -> Vec<u8> {
        match &mut self.role {
            Role::Host(world) => world.snapshot(for_slot),
            Role::Client(_) => Vec::new(),
        }
    }

    pub fn checkpoint(&self) -> Vec<u8> {
        match &self.role {
            Role::Host(world) => world.checkpoint(),
            Role::Client(_) => Vec::new(),
        }
    }

    pub fn resume(&mut self, checkpoint: &[u8]) -> bool {
        match &mut self.role {
            Role::Host(world) => world.resume(checkpoint),
            Role::Client(_) => false,
        }
    }

    pub fn set_epoch(&mut self, epoch: u8) -> bool {
        match &mut self.role {
            Role::Host(world) => {
                world.set_epoch(epoch);
                true
            }
            Role::Client(_) => false,
        }
    }

    pub fn set_online(&mut self) -> bool {
        match &mut self.role {
            Role::Host(world) => {
                world.set_online();
                true
            }
            Role::Client(_) => false,
        }
    }

    pub fn local_input(&mut self, cmd16: &[u8]) -> Vec<u8> {
        match &mut self.role {
            Role::Host(_) => Vec::new(),
            Role::Client(replica) => replica.local_input(cmd16),
        }
    }

    pub fn take_predicted_shots(&mut self) -> Vec<f32> {
        match &mut self.role {
            Role::Host(_) => Vec::new(),
            Role::Client(replica) => replica.take_predicted_shots(),
        }
    }

    pub fn apply_snapshot(&mut self, bytes: &[u8]) -> bool {
        match &mut self.role {
            Role::Host(_) => false,
            Role::Client(replica) => replica.apply_snapshot(bytes),
        }
    }

    pub fn view_tick(&self) -> u32 {
        match &self.role {
            Role::Host(world) => world.tick_count,
            Role::Client(replica) => replica.view_tick(),
        }
    }

    pub fn tick(&mut self) {
        match &mut self.role {
            Role::Host(world) => world.tick(),
            Role::Client(replica) => replica.tick(),
        }
    }

    pub fn fast_forward(&self) -> bool {
        matches!(&self.role, Role::Host(world) if world.fast_forward)
    }

    pub fn view(&mut self, local_slot: u8, alpha: f32) {
        match &mut self.role {
            Role::Host(world) => {
                world.view(local_slot, alpha);
            }
            Role::Client(replica) => replica.view(local_slot, alpha),
        }
    }

    pub fn view_ptr(&self) -> *const u8 {
        match &self.role {
            Role::Host(world) => world.view_ptr(),
            Role::Client(replica) => replica.view_ptr(),
        }
    }

    pub fn view_len(&self) -> usize {
        match &self.role {
            Role::Host(world) => world.view_len(),
            Role::Client(replica) => replica.view_len(),
        }
    }

    pub fn los(&self, ax: f32, ay: f32, az: f32, bx: f32, by: f32, bz: f32) -> bool {
        match &self.role {
            Role::Host(world) => world.los(Vec3::new(ax, ay, az), Vec3::new(bx, by, bz)),
            Role::Client(replica) => replica.los(Vec3::new(ax, ay, az), Vec3::new(bx, by, bz)),
        }
    }

    pub fn state_hash(&self) -> u32 {
        match &self.role {
            Role::Host(world) => world.state_hash(),
            Role::Client(replica) => replica.state_hash(),
        }
    }
}
