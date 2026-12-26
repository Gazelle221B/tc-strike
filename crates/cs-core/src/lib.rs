#![forbid(unsafe_code)]

#[cfg(target_arch = "wasm32")]
pub mod api;
pub mod bot;
pub mod combat;
pub mod map;
pub mod math;
pub mod params;
pub mod player;
pub mod replica;
pub mod round;
pub mod shutters;
pub mod tactics;
pub mod weapon;
pub mod wire;
pub mod world;
