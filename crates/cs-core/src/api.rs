use wasm_bindgen::prelude::*;

use crate::{math::Vec3, wire, world::World};

#[wasm_bindgen]
pub struct Game {
    world: World,
}

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(constructor)]
    pub fn new(params_json: &str, map_json: &str, seed: u32, role: u8) -> Result<Game, JsError> {
        match role {
            0 => World::new(params_json, map_json, seed)
                .map(|world| Self { world })
                .map_err(|error| JsError::new(&error)),
            1 => Err(JsError::new("Client role is reserved for S4")),
            _ => Err(JsError::new("Unknown game role")),
        }
    }

    pub fn layout_json() -> String {
        wire::layout_json()
    }

    pub fn content_hash(&self) -> u32 {
        self.world.content_hash()
    }

    pub fn set_solo(&mut self, solo: bool) -> bool {
        self.world.set_solo(solo)
    }

    pub fn set_slot(&mut self, slot: u8, team: u8, kind: u8, difficulty: u8) -> bool {
        self.world.set_slot(slot, team, kind, difficulty)
    }

    pub fn push_input(&mut self, slot: u8, packet: &[u8]) -> bool {
        self.world.push_input(slot, packet)
    }

    pub fn command(&mut self, slot: u8, kind: u8, arg: u8) -> bool {
        self.world.command(slot, kind, arg)
    }

    pub fn take_events(&mut self) -> Vec<u8> {
        self.world.take_events()
    }

    pub fn snapshot(&mut self, for_slot: u8) -> Vec<u8> {
        self.world.snapshot(for_slot)
    }

    pub fn checkpoint(&self) -> Vec<u8> {
        self.world.checkpoint()
    }

    pub fn resume(&mut self, checkpoint: &[u8]) -> bool {
        self.world.resume(checkpoint)
    }

    // A Host cannot originate Client prediction packets or consume Client snapshots.
    pub fn local_input(&mut self, _cmd16: &[u8]) -> Vec<u8> {
        Vec::new()
    }

    pub fn apply_snapshot(&mut self, _bytes: &[u8]) -> bool {
        false
    }

    pub fn tick(&mut self) {
        self.world.tick();
    }

    pub fn fast_forward(&self) -> bool {
        self.world.fast_forward
    }

    pub fn view(&mut self, local_slot: u8, alpha: f32) {
        self.world.view(local_slot, alpha);
    }

    pub fn view_ptr(&self) -> *const u8 {
        self.world.view_ptr()
    }

    pub fn view_len(&self) -> usize {
        self.world.view_len()
    }

    pub fn los(&self, ax: f32, ay: f32, az: f32, bx: f32, by: f32, bz: f32) -> bool {
        self.world.los(Vec3::new(ax, ay, az), Vec3::new(bx, by, bz))
    }

    pub fn state_hash(&self) -> u32 {
        self.world.state_hash()
    }
}
