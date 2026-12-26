//! The two breakable firing shutters: impacts, rays, resets and the wire.
use std::{hint::black_box, time::Instant};

use cs_core::{
    map::{Map, DE_MIST_JSON},
    math::{asinf, atan2f, quantize_pitch, quantize_yaw, Vec3},
    params::{Params, DEFAULT_JSON},
    player::{InputCmd, ANCHOR, FIRE, FORWARD, JUMP, SCAN, VEIL},
    replica::Replica,
    round::Phase,
    shutters::{ShutterState, OPEN},
    weapon::{BLADE, PISTOL},
    wire::{self, layout_json, Event, EventKind, Snapshot, SHUTTER_MASK, VIEW_FLAG},
    world::World,
};

const GA: usize = 0;
const ARCH: usize = 1;
/// Per shutter: a clear floor spot south of it and one north of it.
const SPOTS: [[(f32, f32); 2]; 2] = [
    [(20.5, 0.5), (20.5, -6.0)],
    [(-1.75, -10.0), (-1.75, -17.0)],
];

/// Exact aim, so that every bullet goes where the test points it.
fn params_json() -> String {
    let mut params = Params::from_json(DEFAULT_JSON).unwrap();
    for w in &mut params.weapons {
        (w.base_deg, w.move_deg, w.air_deg, w.spray_grow) = (0.0, 0.0, 0.0, 0.0);
        (w.recoil_v, w.recoil_h) = (0.0, 0.0);
    }
    serde_json::to_string(&params).unwrap()
}

/// Humans in slots 0, 1 (ATK) and 3, 4 (DEF), already live and out of the way.
fn live(operations: bool) -> World {
    let mut world = World::new(&params_json(), DE_MIST_JSON, 7).unwrap();
    assert!(world.set_operations(operations));
    for (slot, team) in [(0, 0), (1, 0), (3, 1), (4, 1)] {
        assert!(world.set_slot(slot, team, 1, 1));
    }
    go_live(&mut world);
    world
}

fn go_live(world: &mut World) {
    world.round.ticks_left = 1;
    world.tick();
    assert_eq!(world.round.phase, Phase::Live);
    world.take_events();
}

fn stand(world: &mut World, slot: usize, (x, z): (f32, f32)) {
    let p = world.players[slot].as_mut().unwrap();
    p.position = Vec3::new(x, 0.0, z);
    p.velocity = Vec3::ZERO;
}

fn eye(world: &World, slot: usize) -> Vec3 {
    world.players[slot]
        .as_ref()
        .unwrap()
        .eye(&world.params.movement)
}

fn hp(world: &World, slot: usize) -> u8 {
    world.players[slot].as_ref().unwrap().hp
}

fn aim(world: &mut World, slot: usize, target: Vec3) {
    let delta = (target - eye(world, slot)).normalized();
    let p = world.players[slot].as_mut().unwrap();
    p.yaw = quantize_yaw(atan2f(-delta.x, -delta.z));
    p.pitch = quantize_pitch(asinf(delta.y));
}

/// One tick with the given buttons held at the current aim.
fn step(world: &mut World, held: &[(u8, u16)]) -> Vec<Event> {
    for &(slot, buttons) in held {
        let p = world.players[usize::from(slot)].as_ref().unwrap();
        let cmd = InputCmd {
            seq: world.tick_count + 1,
            buttons,
            yaw: p.yaw,
            pitch: p.pitch,
            weapon_sel: 0,
            view_tick: world.tick_count + 1,
        };
        assert!(world.push_local_input(slot, cmd));
    }
    world.tick();
    world.drain_events().collect()
}

/// One trigger pull in a single tick by every given slot, then the cooldown.
fn fire(world: &mut World, slots: &[u8]) -> Vec<Event> {
    let events = step(world, &slots.iter().map(|&s| (s, FIRE)).collect::<Vec<_>>());
    let shots = events.iter().filter(|e| e.kind == EventKind::Shot);
    assert_eq!(shots.count(), slots.len());
    for _ in 0..40 {
        step(world, &slots.iter().map(|&s| (s, 0)).collect::<Vec<_>>());
    }
    events
}

fn impact(events: &[Event]) -> Vec3 {
    let shot = events.iter().find(|e| e.kind == EventKind::Shot).unwrap();
    wire::from_cm(shot.pos_cm)
}

fn state(world: &World, index: usize) -> u8 {
    world.map.shutter_state().get(index)
}

fn slot_center(world: &World, index: usize) -> Vec3 {
    let slot = world.map.shutters[index].bounds;
    (slot.min + slot.max) * 0.5
}

/// Slot 0 shoots the shutter from one side with slot 3 standing on the other.
fn duel(operations: bool, index: usize, side: usize) -> World {
    let mut world = live(operations);
    stand(&mut world, 0, SPOTS[index][side]);
    stand(&mut world, 3, SPOTS[index][1 - side]);
    let target = eye(&world, 3);
    aim(&mut world, 0, target);
    world
}

fn opened(index: usize) -> World {
    let mut world = duel(true, index, 0);
    fire(&mut world, &[0]);
    fire(&mut world, &[0]);
    assert_eq!(state(&world, index), OPEN);
    world
}

#[test]
fn two_impacts_from_either_face_open_a_shutter_and_the_third_bullet_passes() {
    for index in [GA, ARCH] {
        for side in [0, 1] {
            let mut world = duel(true, index, side);
            let slot = world.map.shutters[index].bounds;
            let face = [slot.max.z, slot.min.z][side];
            let (a, b) = (eye(&world, 0), eye(&world, 3));
            for hits in [1, OPEN] {
                assert!(!world.los(a, b) && !world.los(b, a));
                let events = fire(&mut world, &[0]);
                assert!((impact(&events).z - face).abs() < 0.011, "absorbed");
                assert_eq!(state(&world, index), hits);
                assert_eq!(state(&world, 1 - index), 0);
                assert_eq!(hp(&world, 3), 100);
            }
            assert!(world.los(a, b) && world.los(b, a));
            assert!(world.sight(a, b) && world.sight(b, a));
            fire(&mut world, &[0]);
            assert!(hp(&world, 3) < 100);
            assert_eq!(state(&world, index), OPEN);
        }
    }
}

#[test]
fn impacts_on_opposite_faces_add_up() {
    let mut world = duel(true, GA, 0);
    let target = eye(&world, 0);
    aim(&mut world, 3, target);
    fire(&mut world, &[0]);
    fire(&mut world, &[3]);
    assert_eq!(state(&world, GA), OPEN);
    assert_eq!([hp(&world, 0), hp(&world, 3)], [100, 100]);
}

#[test]
fn every_shot_of_the_breaking_tick_is_blocked() {
    // The second shooter stands beside the first with a line of its own.
    for cracked in [false, true] {
        let mut world = duel(true, GA, 0);
        stand(&mut world, 1, (19.8, 0.5));
        let target = eye(&world, 3);
        aim(&mut world, 1, target);
        if cracked {
            fire(&mut world, &[0]);
        }
        let events = step(&mut world, &[(0, FIRE), (1, FIRE)]);
        let shots: Vec<_> = events
            .iter()
            .filter(|e| e.kind == EventKind::Shot)
            .collect();
        assert_eq!(shots.len(), 2);
        for shot in shots {
            assert!((wire::from_cm(shot.pos_cm).z + 2.0).abs() < 0.011);
        }
        assert_eq!(hp(&world, 3), 100);
        assert_eq!(state(&world, GA), OPEN);
        assert!(world.los(eye(&world, 1), eye(&world, 3)));
    }
}

#[test]
fn only_the_slot_opens_and_oblique_rays_stop_inside_the_frame() {
    let world = opened(GA);
    let map = &world.map;
    let hit = |from: Vec3, to: Vec3| {
        map.raycast(from, to - from, 1.0)
            .map(|t| from + (to - from) * t)
    };
    // Straight through anywhere in the slot, nowhere around it.
    for (x, y, clear) in [
        (19.05, 1.1, true),
        (21.95, 2.0, true),
        (20.5, 1.5, true),
        (18.95, 1.5, false),
        (22.05, 1.5, false),
        (20.5, 1.0, false),
        (20.5, 2.1, false),
    ] {
        let (south, north) = (Vec3::new(x, y, 0.0), Vec3::new(x, y, -5.0));
        assert_eq!(map.los(south, north), clear, "{x} {y}");
        assert_eq!(map.los(north, south), clear, "{x} {y}");
    }
    // In through the slot, out through the side, top or bottom of the frame.
    for (from, to, stop) in [
        (
            Vec3::new(21.2, 1.5, -1.0),
            Vec3::new(22.4, 1.5, -3.0),
            (0, 22.0),
        ),
        (
            Vec3::new(19.8, 1.5, -4.0),
            Vec3::new(18.6, 1.5, -2.0),
            (0, 19.0),
        ),
        (
            Vec3::new(20.5, 1.4, -1.0),
            Vec3::new(20.5, 2.4, -3.0),
            (1, 2.04),
        ),
        (
            Vec3::new(20.5, 1.6, -4.0),
            Vec3::new(20.5, 0.6, -2.0),
            (1, 1.04),
        ),
    ] {
        let at: [f32; 3] = hit(from, to).expect("frame stops the ray").into();
        assert!((at[stop.0] - stop.1).abs() < 0.001, "{at:?}");
        assert!(at[2] > -3.0 && at[2] < -2.0, "inside the wall: {at:?}");
        assert!(!map.los(from, to) && !map.los(to, from));
    }
}

#[test]
fn oblique_impacts_count_and_the_same_line_then_stops_in_the_frame() {
    let mut world = live(true);
    stand(&mut world, 0, (21.0, 0.0));
    aim(&mut world, 0, Vec3::new(21.9, 1.5, -2.0));
    for hits in [1, OPEN] {
        let events = fire(&mut world, &[0]);
        assert!((impact(&events).z + 2.0).abs() < 0.011);
        assert_eq!(state(&world, GA), hits);
    }
    let at = impact(&fire(&mut world, &[0]));
    assert!(
        (at.x - 22.0).abs() < 0.011 && at.z < -2.0 && at.z > -3.0,
        "{at:?}"
    );
}

#[test]
fn walls_players_blades_and_gadgets_leave_a_shutter_intact() {
    let mut world = duel(true, GA, 0);
    // The frame around the slot.
    for target in [
        Vec3::new(18.7, 1.5, -2.0),
        Vec3::new(22.3, 1.5, -2.0),
        Vec3::new(20.5, 0.9, -2.0),
        Vec3::new(20.5, 2.2, -2.0),
    ] {
        aim(&mut world, 0, target);
        fire(&mut world, &[0]);
        assert_eq!(state(&world, GA), 0, "{target:?}");
    }
    // A cover solid and then an enemy in the line of fire.
    stand(&mut world, 0, (21.0, 12.0));
    aim(&mut world, 0, Vec3::new(21.0, 1.05, -2.0));
    assert!((5.0..7.0).contains(&impact(&fire(&mut world, &[0])).z));
    assert_eq!(state(&world, GA), 0);
    stand(&mut world, 0, SPOTS[GA][0]);
    stand(&mut world, 3, (20.5, -1.0));
    let center = slot_center(&world, GA);
    aim(&mut world, 0, center);
    fire(&mut world, &[0]);
    assert!(hp(&world, 3) < 100);
    assert_eq!(state(&world, GA), 0);

    // A blade within reach.
    stand(&mut world, 3, SPOTS[GA][1]);
    stand(&mut world, 0, (20.5, -1.6));
    world.players[0].as_mut().unwrap().loadout.active = BLADE;
    let center = slot_center(&world, GA);
    aim(&mut world, 0, center);
    let events = fire(&mut world, &[0]);
    assert!((impact(&events).z + 2.0).abs() < 0.011, "blade reached it");
    // Every gadget aimed at it.
    world.players[0].as_mut().unwrap().loadout.active = PISTOL;
    stand(&mut world, 0, (20.5, 1.5));
    for button in [SCAN, VEIL, ANCHOR] {
        step(&mut world, &[(0, button)]);
        step(&mut world, &[(0, 0)]);
    }
    assert_eq!(world.tactics().devices().len(), 3);
    assert_eq!(world.map.shutter_state(), ShutterState::default());
}

#[test]
fn shutters_are_inert_without_operations() {
    let mut world = duel(false, GA, 0);
    for _ in 0..5 {
        fire(&mut world, &[0]);
    }
    assert_eq!(world.map.shutter_state(), ShutterState::default());
    assert!(!world.los(eye(&world, 0), eye(&world, 3)));
    assert_eq!(hp(&world, 3), 100);
    assert_eq!(world.snapshot(0)[2], 0);
}

#[test]
fn nobody_moves_through_an_open_shutter() {
    for index in [GA, ARCH] {
        let mut world = opened(index);
        let m = world.params.movement.clone();
        let center = slot_center(&world, index);
        let wall = world.map.shutters[index].bounds;
        for lift in 0..30 {
            let feet = Vec3::new(center.x, lift as f32 * 0.1, center.z);
            assert!(!world.map.can_occupy(feet, m.half_width, m.crouch_height));
        }
        let [south, north] = SPOTS[index].map(|(x, z)| Vec3::new(x, 0.0, z));
        assert!(!world
            .map
            .walkable_segment(south, north, m.half_width, m.crouch_height));
        stand(&mut world, 0, (center.x, wall.max.z + 1.5));
        aim(&mut world, 0, center);
        for tick in 0..300 {
            let jump = if tick % 2 == 0 { JUMP } else { 0 };
            step(&mut world, &[(0, FORWARD | jump)]);
            let z = world.players[0].as_ref().unwrap().position.z;
            assert!(z >= wall.max.z + m.half_width - 0.001, "{z}");
        }
    }
}

#[test]
fn shutters_stay_open_after_the_round_and_close_for_the_next_buy() {
    for number in [1, World::with_defaults(1).params.round.side_swap_after] {
        let mut world = live(true);
        world.round.number = number;
        world.round.scores = [number - 1, 0];
        stand(&mut world, 0, SPOTS[GA][0]);
        let center = slot_center(&world, GA);
        aim(&mut world, 0, center);
        fire(&mut world, &[0]);
        fire(&mut world, &[0]);
        world.round.ticks_left = 1;
        world.tick();
        assert_eq!(world.round.phase, Phase::RoundEnd);
        assert_eq!(state(&world, GA), OPEN);
        assert!(Snapshot::decode_for_map(&world.snapshot(0), &world.map).is_some());
        world.round.ticks_left = 1;
        world.tick();
        assert_eq!(world.round.phase, Phase::Buy);
        assert_eq!(world.map.shutter_state(), ShutterState::default());
        let [south, north] = SPOTS[GA].map(|(x, z)| Vec3::new(x, 1.62, z));
        assert!(!world.los(south, north));
    }
}

#[test]
fn a_checkpoint_restart_closes_every_shutter() {
    let mut world = live(true);
    let checkpoint = world.checkpoint();
    stand(&mut world, 0, SPOTS[ARCH][0]);
    let center = slot_center(&world, ARCH);
    aim(&mut world, 0, center);
    fire(&mut world, &[0]);
    fire(&mut world, &[0]);
    assert_eq!(state(&world, ARCH), OPEN);
    assert!(world.resume(&checkpoint));
    assert_eq!(world.map.shutter_state(), ShutterState::default());
    assert_eq!(world.snapshot(0)[2], 0);

    // A new host starts from the same closed state.
    let mut host = World::new(&params_json(), DE_MIST_JSON, 7).unwrap();
    assert!(host.set_operations(true) && host.resume(&checkpoint));
    assert_eq!(host.state_hash(), {
        assert!(world.resume(&checkpoint));
        world.state_hash()
    });
}

#[test]
fn the_state_hash_covers_shutters() {
    // Without its shutters the second world plays the same shot identically.
    let mut world = duel(true, GA, 0);
    let mut plain = duel(true, GA, 0);
    plain.map.shutters.clear();
    assert_eq!(world.state_hash(), plain.state_hash());
    for hits in [1, OPEN] {
        fire(&mut world, &[0]);
        fire(&mut plain, &[0]);
        assert_eq!((state(&world, GA), state(&plain, GA)), (hits, 0));
        assert_ne!(world.state_hash(), plain.state_hash());
    }
}

#[test]
fn a_replica_follows_the_host_rays_view_and_predicted_bullets() {
    let mut host = duel(true, GA, 0);
    host.set_online();
    let mut client = Replica::new(&params_json(), DE_MIST_JSON, 7).unwrap();
    assert!(client.apply_snapshot(&host.snapshot(0)));
    let (yaw, pitch) = {
        let p = host.players[0].as_ref().unwrap();
        (p.yaw, p.pitch)
    };
    let mut endpoints = Vec::new();
    for tick in 0..100_u32 {
        let cmd = InputCmd {
            seq: tick + 1,
            buttons: if tick % 40 == 0 { FIRE } else { 0 },
            yaw,
            pitch,
            weapon_sel: 0,
            view_tick: client.view_tick(),
        };
        let packet = client.local_input(&cmd.encode());
        client.tick();
        assert!(host.push_input(0, &packet));
        host.tick();
        let shots = host.drain_events().filter(|e| e.kind == EventKind::Shot);
        let truth: Vec<_> = shots.map(|e| wire::from_cm(e.pos_cm)).collect();
        let predicted: Vec<_> = client
            .take_predicted_shots()
            .chunks(5)
            .map(|s| Vec3::new(s[2], s[3], s[4]))
            .collect();
        assert_eq!(truth.len(), predicted.len());
        for (a, b) in truth.iter().zip(&predicted) {
            assert!((*a - *b).length() < 0.02, "{a:?} {b:?}");
            endpoints.push(b.z);
        }
        assert!(client.apply_snapshot(&host.snapshot(0)));

        client.view(0, 1.0);
        assert!(host.view(0, 1.0));
        let flags = host.map.shutter_state().flags();
        assert_eq!(client.view_bytes()[2], VIEW_FLAG | flags);
        assert_eq!(host.view_bytes()[2], VIEW_FLAG | flags);
        assert_eq!(client.view_len(), host.view_len());
        for x in [18.5, 19.5, 20.5, 21.5, 22.5] {
            for y in [0.5, 1.2, 1.9, 2.5] {
                let (a, b) = (Vec3::new(x, y, 0.0), Vec3::new(20.5, 1.5, -5.0));
                assert_eq!(client.los(a, b), host.los(a, b));
                assert_eq!(client.los(b, a), host.los(b, a));
            }
        }
    }
    // Two bullets absorbed by the south face, the third reaches the enemy.
    assert_eq!(endpoints.len(), 3);
    assert!((endpoints[0] + 2.0).abs() < 0.01 && (endpoints[1] + 2.0).abs() < 0.01);
    assert!(endpoints[2] < -5.0);
    assert!(hp(&host, 3) < 100);
}

#[test]
fn snapshots_carry_two_bits_per_shutter_and_reject_impossible_ones() {
    let layout: serde_json::Value = serde_json::from_str(&layout_json()).unwrap();
    assert_eq!(
        layout["snapshotFlags"],
        serde_json::json!({ "view": 1, "fastForward": 2, "shutterMask": 60 })
    );
    assert_eq!(layout["header"]["size"], 32);

    let world = live(true);
    let snapshot = world.snapshot(0);
    let with = |flags: u8, phase: Phase| {
        let mut bytes = snapshot.clone();
        (bytes[2], bytes[12]) = (flags, phase as u8);
        if phase == Phase::Buy {
            bytes[19] = wire::NONE; // nobody carries the bomb yet
        }
        bytes
    };
    let mut one: serde_json::Value = serde_json::from_str(DE_MIST_JSON).unwrap();
    one["shutters"].as_array_mut().unwrap().truncate(1);
    let one = Map::from_json(&one.to_string()).unwrap();
    for ga in 0..4_u8 {
        for arch in 0..4_u8 {
            let flags = ga << 2 | arch << 4;
            assert_eq!(flags & !SHUTTER_MASK, 0);
            let legal = ga < 3 && arch < 3;
            assert_eq!(ShutterState::from_flags(flags).is_some(), legal);
            let live = with(flags, Phase::Live);
            let decoded = Snapshot::decode_for_map(&live, &world.map);
            assert_eq!(decoded.is_some(), legal, "{flags}");
            if let Some(decoded) = decoded {
                assert_eq!(decoded.encode(), live);
                assert_eq!(
                    ShutterState::from_flags(flags).unwrap().flags(),
                    flags,
                    "GA is the lower pair"
                );
            }
            assert_eq!(
                Snapshot::decode_for_map(&live, &one).is_some(),
                legal && arch == 0
            );
            let buy = Snapshot::decode(&with(flags, Phase::Buy));
            assert_eq!(buy.is_some(), flags == 0);
            // A rejected snapshot changes nothing on the client.
            let mut client = Replica::new(&params_json(), DE_MIST_JSON, 7).unwrap();
            let before = client.state_hash();
            assert_eq!(client.apply_snapshot(&live), legal);
            let [south, north] = SPOTS[GA].map(|(x, z)| Vec3::new(x, 1.62, z));
            assert_eq!(client.los(south, north), legal && ga == OPEN);
            assert_eq!(client.state_hash() == before, !legal);
        }
    }
    for flag in [64, 128] {
        assert!(Snapshot::decode(&with(flag, Phase::Live)).is_none());
    }
}

#[test]
fn maps_may_omit_shutters_but_not_misplace_them() {
    let source: serde_json::Value = serde_json::from_str(DE_MIST_JSON).unwrap();
    let check = |edit: &dyn Fn(&mut serde_json::Value)| {
        let mut map = source.clone();
        edit(&mut map);
        Map::from_json(&map.to_string()).is_ok()
    };
    assert!(check(&|_| {}));
    assert!(check(&|m| {
        m.as_object_mut().unwrap().remove("shutters");
    }));
    assert!(check(&|m| m["shutters"] = serde_json::json!([])));
    let bad: [(&str, serde_json::Value); 10] = [
        (
            "unknown solid",
            serde_json::json!({"id":"NONE","min":[19,1.04,-3],"max":[22,2.04,-2]}),
        ),
        (
            "other solid",
            serde_json::json!({"id":"H1","min":[19,1.04,-3],"max":[22,2.04,-2]}),
        ),
        (
            "too tall",
            serde_json::json!({"id":"GA","min":[19,1.04,-3],"max":[22,2.6,-2]}),
        ),
        (
            "too low",
            serde_json::json!({"id":"GA","min":[19,1.04,-3],"max":[22,1.5,-2]}),
        ),
        (
            "off center",
            serde_json::json!({"id":"GA","min":[18.5,1.04,-3],"max":[21.5,2.04,-2]}),
        ),
        (
            "shallow",
            serde_json::json!({"id":"GA","min":[19,1.04,-2.8],"max":[22,2.04,-2]}),
        ),
        (
            "full width",
            serde_json::json!({"id":"GA","min":[18,1.04,-3],"max":[23,2.04,-2]}),
        ),
        (
            "on the floor",
            serde_json::json!({"id":"GA","min":[19,0,-3],"max":[22,1,-2]}),
        ),
        (
            "inverted",
            serde_json::json!({"id":"GA","min":[22,1.04,-3],"max":[19,2.04,-2]}),
        ),
        ("duplicate", source["shutters"][1].clone()),
    ];
    for (name, shutter) in bad {
        assert!(!check(&|m| m["shutters"][0] = shutter.clone()), "{name}");
    }
    assert!(!check(&|m| {
        let extra = m["shutters"][0].clone();
        m["shutters"].as_array_mut().unwrap().push(extra);
    }));
    // Another solid inside the slot would never let it open.
    assert!(!check(&|m| {
        let crate_ = serde_json::json!({"id":"PLUG","min":[20,0,-3.5],"max":[21,1.4,-2.5]});
        m["solids"].as_array_mut().unwrap().push(crate_);
    }));
}

#[test]
#[ignore = "ray cost with shutters closed and open"]
fn raycast_benchmark() {
    let closed = live(true);
    let open = opened(GA);
    let mut bare = live(true);
    bare.map.shutters.clear();
    let points: Vec<_> = (0..4096)
        .map(|i| {
            let t = i as f32;
            Vec3::new(
                (t * 7.31) % 50.0 - 25.0,
                0.4 + (t * 0.37) % 1.6,
                (t * 3.77) % 46.0 - 23.0,
            )
        })
        .collect();
    for round in 0..3 {
        for (name, world) in [("no shutters", &bare), ("closed", &closed), ("open", &open)] {
            let start = Instant::now();
            let mut clear = 0_u32;
            for _ in 0..200 {
                for pair in points.windows(2) {
                    clear += u32::from(black_box(&world.map).los(pair[0], pair[1]));
                }
            }
            let ns = start.elapsed().as_nanos() as f64 / (200.0 * 4095.0);
            println!("{round} {name}: {ns:.1} ns per ray, {clear} clear");
        }
    }
}
