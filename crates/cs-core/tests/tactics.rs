use cs_core::{
    bot::{think, BotMemory},
    map::DE_MIST_JSON,
    math::{
        asinf, atan2f, fnv1a32, fnv1a32_continue, quantize_pitch, quantize_yaw, Vec3, FNV_OFFSET,
        HZ,
    },
    params::DEFAULT_JSON,
    player::{
        InputCmd, PlayerState, ANCHOR, BACK, BUTTON_MASK, CROUCH, FIRE, FORWARD, LEFT, RIGHT, SCAN,
        USE, VEIL, WALK,
    },
    replica::Replica,
    round::{BombState, Phase, Reason, Team},
    tactics::{
        Gadget, ANCHOR_ARM_TICKS, ANCHOR_HEIGHT, ANCHOR_RADIUS, ANCHOR_RANGE, ANCHOR_REPEAT_TICKS,
        SCAN_RADIUS, SCAN_RANGE, SCAN_TICKS, VEIL_HEIGHT, VEIL_RADIUS, VEIL_RANGE, VEIL_TICKS,
    },
    wire::{layout_json, Event, EventKind, Snapshot, EVENT_LEN, NONE, PROTO},
    world::World,
};

/// Humans in slots 0 (ATK) and 3 (DEF) on open ground, already live.
fn arena() -> World {
    let mut world = World::with_defaults(7);
    assert!(world.set_operations(true));
    assert!(world.set_slot(0, 0, 1, 1) && world.set_slot(3, 1, 1, 1));
    world.map.solids.clear();
    go_live(&mut world);
    stand(&mut world, 0, 0.0, 10.0);
    stand(&mut world, 3, 0.0, -20.0);
    world
}

fn go_live(world: &mut World) {
    world.round.ticks_left = 1;
    world.tick();
    assert_eq!(world.round.phase, Phase::Live);
    world.take_events();
}

fn stand(world: &mut World, slot: usize, x: f32, z: f32) {
    let p = world.players[slot].as_mut().unwrap();
    p.position = Vec3::new(x, 0.0, z);
    p.velocity = Vec3::ZERO;
}

fn player(world: &World, slot: usize) -> &PlayerState {
    world.players[slot].as_ref().unwrap()
}

fn eye(world: &World, slot: usize) -> Vec3 {
    player(world, slot).eye(&world.params.movement)
}

fn aim(world: &mut World, slot: usize, target: Vec3) {
    let delta = (target - eye(world, slot)).normalized();
    let p = world.players[slot].as_mut().unwrap();
    p.yaw = quantize_yaw(atan2f(-delta.x, -delta.z));
    p.pitch = quantize_pitch(asinf(delta.y));
}

/// Ticks once with the given buttons held; other humans idle.
fn step(world: &mut World, held: &[(u8, u16)]) -> Vec<Event> {
    for &(slot, buttons) in held {
        let p = player(world, usize::from(slot));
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

fn of(events: &[Event], kind: EventKind) -> Vec<Event> {
    events.iter().copied().filter(|e| e.kind == kind).collect()
}

fn unpack(bytes: &[u8]) -> Vec<Event> {
    assert_eq!(bytes.len() % EVENT_LEN, 0);
    bytes
        .chunks(EVENT_LEN)
        .map(|b| Event::decode(b).unwrap())
        .collect()
}

const BUTTONS: [(u16, EventKind); 3] = [
    (SCAN, EventKind::Scan),
    (VEIL, EventKind::Veil),
    (ANCHOR, EventKind::Anchor),
];

#[test]
fn wire_names_and_masks_match_the_agreed_abi() {
    let layout: serde_json::Value = serde_json::from_str(&layout_json()).unwrap();
    assert_eq!((SCAN, VEIL, ANCHOR), (2048, 4096, 8192));
    assert_eq!(layout["event"]["size"], 12);
    for (name, value) in [("scan", 2048), ("veil", 4096), ("anchor", 8192)] {
        assert_eq!(layout["buttons"][name], value);
    }
    for (name, kind) in [
        ("scan", EventKind::Scan),
        ("veil", EventKind::Veil),
        ("anchor", EventKind::Anchor),
        ("reveal", EventKind::Reveal),
        ("disarm", EventKind::Disarm),
    ] {
        assert_eq!(layout["eventKind"][name], kind as u8);
        let mut bytes = [0; EVENT_LEN];
        bytes[0] = kind as u8;
        assert_eq!(Event::decode(&bytes).unwrap().encode(), bytes);
    }
    assert_eq!(layout["eventKind"]["scan"], 22);
    assert_eq!(layout["eventKind"]["disarm"], 26);
    let cmd = |buttons| InputCmd {
        buttons,
        ..InputCmd::default()
    };
    assert!(cmd(SCAN | VEIL | ANCHOR).valid() && !cmd(BUTTON_MASK + 1).valid());
}

#[test]
fn rules_are_opt_in_and_fixed_once_live() {
    let mut world = World::with_defaults(7);
    assert!(world.set_slot(0, 0, 1, 1) && world.set_slot(3, 1, 1, 1));
    go_live(&mut world);
    assert!(!world.set_operations(true), "live rounds keep their rules");
    for (button, _) in BUTTONS {
        assert!(step(&mut world, &[(0, button)]).is_empty());
        step(&mut world, &[(0, 0)]);
    }
    assert!(world.operations().is_empty() && !world.tactics().enabled());
}

#[test]
fn each_gadget_deploys_once_per_round_on_a_button_edge() {
    for (button, kind) in BUTTONS {
        let mut world = arena();
        let first = step(&mut world, &[(0, button)]);
        assert_eq!(first.len(), 1);
        let event = first[0];
        assert_eq!(
            (event.kind, event.slot_a, event.slot_b, event.arg),
            (kind, 0, NONE, 0)
        );
        assert_eq!(event.tick_lo, world.tick_count as u16);
        for buttons in [button, 0, button, 0, button] {
            assert!(step(&mut world, &[(0, buttons)]).is_empty());
        }
        assert_eq!(world.operations(), event.encode());
        // The charge is personal.
        assert_eq!(step(&mut world, &[(3, button)])[0].slot_a, 3);
    }
    // Simultaneous presses spend one charge; the others need a new edge.
    let mut world = arena();
    let all = SCAN | VEIL | ANCHOR;
    assert_eq!(step(&mut world, &[(0, all)]).len(), 1);
    assert!(step(&mut world, &[(0, all)]).is_empty());
    step(&mut world, &[(0, 0)]);
    assert_eq!(step(&mut world, &[(0, all)])[0].kind, EventKind::Veil);
    step(&mut world, &[(0, 0)]);
    assert_eq!(step(&mut world, &[(0, all)])[0].kind, EventKind::Anchor);
}

#[test]
fn deployment_needs_a_free_living_player_in_a_live_round() {
    // Held since buy time: no edge after going live.
    let mut world = World::with_defaults(7);
    assert!(world.set_operations(true));
    assert!(world.set_slot(0, 0, 1, 1) && world.set_slot(3, 1, 1, 1));
    for _ in 0..3 {
        assert!(step(&mut world, &[(0, SCAN)]).is_empty());
    }
    world.round.ticks_left = 1;
    step(&mut world, &[(0, SCAN)]);
    assert_eq!(world.round.phase, Phase::Live);
    assert!(step(&mut world, &[(0, SCAN)]).is_empty());
    assert!(world.operations().is_empty());

    // Planting occupies both hands.
    let mut world = arena();
    let site = world.map.sites[0].center();
    stand(&mut world, 0, site.x, site.z);
    world.round.bomb.carrier = Some(0);
    let events = step(&mut world, &[(0, USE | SCAN)]);
    assert_eq!(of(&events, EventKind::PlantStart).len(), 1);
    assert!(world.operations().is_empty());

    // Missing input repeats briefly, then idles, without another edge.
    let mut world = arena();
    step(&mut world, &[(0, SCAN)]);
    for _ in 0..40 {
        assert!(of(&step(&mut world, &[]), EventKind::Scan).is_empty());
    }

    let mut world = arena();
    world.round.phase = Phase::RoundEnd;
    world.round.outcome = Some((Team::Atk, Reason::Elimination));
    world.round.ticks_left = 50;
    for (button, _) in BUTTONS {
        assert!(step(&mut world, &[(0, button)]).is_empty());
    }
    assert!(world.operations().is_empty());
}

#[test]
fn open_ground_distances_follow_the_aim() {
    let world = arena();
    let eye = eye(&world, 0);
    let place = |kind: Gadget, pitch: f32| {
        let center = kind
            .place(&world.map, eye, 0, quantize_pitch(pitch))
            .unwrap();
        (eye.z - center.z, center.y)
    };
    for (kind, range, height) in [
        (Gadget::Scan, SCAN_RANGE, 0.35),
        (Gadget::Veil, VEIL_RANGE, VEIL_HEIGHT),
        (Gadget::Anchor, ANCHOR_RANGE, ANCHOR_HEIGHT),
    ] {
        for pitch in [0.0, 0.7] {
            let (distance, y) = place(kind, pitch);
            assert!((distance - range).abs() < 0.01 && (y - height).abs() < 0.01);
        }
    }
    let down = -atan2f(eye.y, 4.0);
    assert!((place(Gadget::Scan, down).0 - 4.0).abs() < 0.02);
    assert!((place(Gadget::Veil, down).0 - 4.0).abs() < 0.02);
    assert!((place(Gadget::Anchor, down).0 - ANCHOR_RANGE).abs() < 0.01);
    assert!(place(Gadget::Scan, -1.5).0 >= 0.49);
}

#[test]
fn no_placement_passes_a_wall_anywhere_on_the_map() {
    let world = World::with_defaults(1);
    let map = &world.map;
    let (mut placed, mut clipped) = (0, 0);
    for point in &map.waypoints {
        let eye = point.position() + Vec3::new(0.0, 1.62, 0.0);
        for yaw in (0..=u16::MAX).step_by(1024) {
            for pitch in [-0.6, -0.2, 0.0, 0.5] {
                for (kind, range) in [
                    (Gadget::Scan, SCAN_RANGE),
                    (Gadget::Veil, VEIL_RANGE),
                    (Gadget::Anchor, ANCHOR_RANGE),
                ] {
                    let Some(center) = kind.place(map, eye, yaw, quantize_pitch(pitch)) else {
                        continue;
                    };
                    let distance = (center - eye).horizontal().length();
                    assert!(map.los(eye, center), "{kind:?} from {} yaw {yaw}", point.id);
                    assert!(map.can_occupy(center.horizontal(), 0.2, 0.4));
                    assert!(distance <= range + 0.02);
                    placed += 1;
                    clipped += u32::from(pitch >= 0.0 && distance < range - 0.1);
                }
            }
        }
    }
    assert!(placed > 10_000 && clipped > 1_000, "{placed} {clipped}");
}

#[test]
fn a_blocked_placement_keeps_the_charge() {
    let mut world = World::with_defaults(7);
    assert!(world.set_operations(true));
    assert!(world.set_slot(0, 0, 1, 1) && world.set_slot(3, 1, 1, 1));
    go_live(&mut world);
    // Nose against H1's west face, looking east into it.
    stand(&mut world, 0, 3.7, 5.0);
    world.players[0].as_mut().unwrap().yaw = 49152;
    for (button, _) in BUTTONS {
        assert!(step(&mut world, &[(0, button)]).is_empty());
        step(&mut world, &[(0, 0)]);
    }
    assert!(world.operations().is_empty());
    world.players[0].as_mut().unwrap().yaw = 16384;
    for (button, kind) in BUTTONS {
        assert_eq!(step(&mut world, &[(0, button)])[0].kind, kind);
        step(&mut world, &[(0, 0)]);
    }
}

/// Reveals of slot 3 while it holds `buttons` near a fresh scan by slot 0.
fn scanned(buttons: u16, setup: impl Fn(&mut World)) -> Vec<Event> {
    let mut world = arena();
    // The scan rests at the origin. The target circles it by strafing.
    stand(&mut world, 3, 4.0, 0.0);
    world.players[3].as_mut().unwrap().yaw = 0;
    setup(&mut world);
    // Get up to speed first.
    for _ in 0..24 {
        step(&mut world, &[(3, buttons)]);
    }
    let mut found = Vec::new();
    for tick in 0..SCAN_TICKS + 64 {
        let gadget = if tick == 0 { SCAN } else { 0 };
        let events = step(&mut world, &[(0, gadget), (3, buttons)]);
        for event in of(&events, EventKind::Reveal) {
            assert_eq!((event.slot_a, event.slot_b, event.arg), (0, 3, 0));
            let actual = cs_core::wire::to_cm(player(&world, 3).position);
            assert_eq!(event.pos_cm, actual, "reveals carry the enemy position");
            assert!(tick < SCAN_TICKS, "reveal from an expired scan");
            found.push(event);
        }
        // Keep the target in range regardless of its stride.
        world.players[3].as_mut().unwrap().position = Vec3::new(4.0, 0.0, 0.0);
    }
    found
}

#[test]
fn scan_pulses_reveal_noise_and_respect_quiet_play() {
    let same = |_: &mut World| ();
    let runs = scanned(FORWARD, same);
    assert_eq!(runs.len(), 3, "one reveal per pulse");
    assert!(runs
        .windows(2)
        .all(|pair| pair[1].tick_lo - pair[0].tick_lo == HZ as u16));
    for quiet in [0, FORWARD | WALK, FORWARD | CROUCH, CROUCH] {
        assert!(scanned(quiet, same).is_empty(), "buttons {quiet}");
    }
    // Standing still but firing gives the position away.
    let rifle = |world: &mut World| {
        let weapon = world.params.weapons[3].clone();
        let p = world.players[3].as_mut().unwrap();
        p.loadout.equip_primary(&weapon);
        p.yaw = 32768;
    };
    assert!(!scanned(FIRE, rifle).is_empty());
    // A wall between the device and the target blocks the pulse.
    let wall = |world: &mut World| {
        world.map.solids = World::with_defaults(1).map.solids[..1].to_vec();
        let bounds = &mut world.map.solids[0].bounds;
        bounds.min = Vec3::new(2.0, 0.0, -3.0);
        bounds.max = Vec3::new(2.5, 3.0, 3.0);
    };
    assert!(scanned(FORWARD, wall).is_empty());
}

/// Reveals of slot 3, standing 4 m from a new scan, which attacks once with
/// `weapon` and selects `then` on the next tick. The front arrives `age` ticks
/// after the attack.
fn scanned_after_attack(weapon: u8, then: u8, age: u32) -> usize {
    let mut world = arena();
    stand(&mut world, 3, 4.0, 0.0);
    let rifle = world.params.weapons[3].clone();
    let p = world.players[3].as_mut().unwrap();
    p.yaw = 32768;
    p.loadout.equip_primary(&rifle);
    p.loadout.active = weapon;
    // The front reaches 4 m on the 28th tick of the pulse.
    let attack = 27 - age;
    let (mut shots, mut reveals) = (0, 0);
    for tick in 0..HZ {
        let cmd = InputCmd {
            seq: world.tick_count + 1,
            buttons: if tick == attack { FIRE } else { 0 },
            yaw: 32768,
            weapon_sel: if tick == attack + 1 { then } else { 0 },
            view_tick: world.tick_count + 1,
            ..InputCmd::default()
        };
        assert!(world.push_local_input(3, cmd));
        let events = step(&mut world, &[(0, if tick == 0 { SCAN } else { 0 })]);
        shots += of(&events, EventKind::Shot).len();
        let found = of(&events, EventKind::Reveal).len();
        assert!(found == 0 || tick == 27, "revealed on tick {tick}");
        reveals += found;
    }
    assert_eq!(shots, 1);
    reveals
}

#[test]
fn scan_hears_gunfire_through_a_swap_but_never_a_blade() {
    const KEEP: u8 = 0;
    const TO_PRIMARY: u8 = 1;
    const TO_PISTOL: u8 = 2;
    const TO_BLADE: u8 = 3;
    for age in [3, 10] {
        for (weapon, then) in [(1, KEEP), (1, TO_BLADE), (3, KEEP), (3, TO_BLADE)] {
            let found = scanned_after_attack(weapon, then, age);
            assert_eq!(found, 1, "weapon {weapon} then {then}, {age} ticks later");
        }
        for then in [KEEP, TO_PISTOL, TO_PRIMARY] {
            assert_eq!(scanned_after_attack(0, then, age), 0, "blade then {then}");
        }
    }
    // Old gunfire has faded, whatever is in hand.
    assert_eq!(scanned_after_attack(1, KEEP, 20), 0);
    assert_eq!(scanned_after_attack(1, TO_BLADE, 20), 0);
    // Holding fire with the blade out swings for the whole scan.
    let blade = |world: &mut World| world.players[3].as_mut().unwrap().loadout.active = 0;
    assert!(scanned(FIRE, blade).is_empty());
    assert_eq!(
        scanned(FORWARD | FIRE, blade).len(),
        3,
        "running still shows"
    );
}

#[test]
fn scan_ignores_teammates_and_targets_beyond_its_radius() {
    let mut world = arena();
    assert!(world.set_slot(1, 0, 1, 1));
    for tick in 0..SCAN_TICKS {
        for (slot, x) in [(1, 3.0), (3, SCAN_RADIUS + 0.3)] {
            let p = world.players[slot].as_mut().unwrap();
            p.position = Vec3::new(x, 0.0, 0.0);
            p.velocity = Vec3::new(0.0, 0.0, -4.5);
        }
        let gadget = if tick == 0 { SCAN } else { 0 };
        let events = step(&mut world, &[(0, gadget), (1, FORWARD), (3, FORWARD)]);
        assert!(of(&events, EventKind::Reveal).is_empty());
    }
}

/// Slot 3 (DEF) sets an anchor at the origin; slot 0 is parked far away.
fn anchored() -> World {
    let mut world = arena();
    stand(&mut world, 0, 20.0, 10.0);
    stand(&mut world, 3, 0.0, 2.0);
    aim(&mut world, 3, Vec3::new(0.0, 1.62, -5.0));
    let event = step(&mut world, &[(3, ANCHOR)])[0];
    assert_eq!((event.kind, event.pos_cm), (EventKind::Anchor, [0, 20, 0]));
    stand(&mut world, 3, 0.0, -20.0);
    world
}

/// Holds slot 0 at `x` moving with `buttons` and collects reveal ticks.
fn trip(world: &mut World, x: f32, buttons: u16, ticks: u32) -> Vec<u32> {
    let mut found = Vec::new();
    for _ in 0..ticks {
        world.players[0].as_mut().unwrap().position = Vec3::new(x, 0.0, 0.0);
        let events = step(world, &[(0, buttons)]);
        for event in of(&events, EventKind::Reveal) {
            assert_eq!((event.slot_a, event.slot_b), (3, 0));
            found.push(world.tick_count);
        }
    }
    found
}

#[test]
fn anchor_arms_then_repeats_only_on_quick_enemies() {
    let mut world = anchored();
    let set = world.tick_count;
    let found = trip(&mut world, 3.0, FORWARD, 400);
    assert_eq!(found[0], set + ANCHOR_ARM_TICKS);
    assert!(found.len() >= 4);
    assert!(found.windows(2).all(|w| w[1] - w[0] == ANCHOR_REPEAT_TICKS));

    for (x, buttons) in [
        (3.0, 0),
        (3.0, FORWARD | WALK),
        (3.0, FORWARD | CROUCH),
        (ANCHOR_RADIUS + 0.2, FORWARD),
    ] {
        assert!(trip(&mut anchored(), x, buttons, 400).is_empty());
    }

    // Still armed much later and after its owner died.
    let mut world = anchored();
    assert!(world.set_slot(4, 1, 1, 1));
    world.players[3].as_mut().unwrap().hp = 0;
    trip(&mut world, 20.0, 0, 20 * HZ);
    assert!(!trip(&mut world, 3.0, FORWARD, 100).is_empty());

    // Out of sight behind a low wall.
    let mut world = anchored();
    world.map.solids = World::with_defaults(1).map.solids[..1].to_vec();
    world.map.solids[0].bounds.min = Vec3::new(1.0, 0.0, -3.0);
    world.map.solids[0].bounds.max = Vec3::new(1.5, 3.0, 3.0);
    assert!(trip(&mut world, 3.0, FORWARD, 200).is_empty());
}

#[test]
fn enemy_shots_destroy_an_anchor_and_friendly_or_blocked_ones_do_not() {
    let target = Vec3::new(0.0, ANCHOR_HEIGHT, 0.0);
    let mut world = anchored();
    stand(&mut world, 3, 0.0, -5.0);
    aim(&mut world, 3, target);
    let events = step(&mut world, &[(3, FIRE)]);
    assert_eq!(of(&events, EventKind::Shot).len(), 1);
    assert!(of(&events, EventKind::Disarm).is_empty(), "own team");
    stand(&mut world, 3, 0.0, -20.0);

    // A crate in the way takes the bullet.
    stand(&mut world, 0, 5.0, 0.0);
    aim(&mut world, 0, target);
    world.map.solids = World::with_defaults(1).map.solids[..1].to_vec();
    world.map.solids[0].bounds.min = Vec3::new(1.0, 0.0, -3.0);
    world.map.solids[0].bounds.max = Vec3::new(2.0, 1.0, 3.0);
    let events = step(&mut world, &[(0, FIRE)]);
    assert_eq!(of(&events, EventKind::Shot).len(), 1);
    assert!(of(&events, EventKind::Disarm).is_empty(), "covered");
    world.map.solids.clear();
    for _ in 0..32 {
        step(&mut world, &[(0, 0)]);
    }

    let events = step(&mut world, &[(0, FIRE)]);
    let disarm = of(&events, EventKind::Disarm)[0];
    assert_eq!(
        (disarm.slot_a, disarm.slot_b, disarm.pos_cm),
        (3, 0, [0, 20, 0])
    );
    assert!(trip(&mut world, 3.0, FORWARD, 200).is_empty());
    // It cannot be destroyed or placed twice.
    stand(&mut world, 0, 5.0, 0.0);
    aim(&mut world, 0, target);
    for _ in 0..32 {
        step(&mut world, &[(0, 0)]);
    }
    assert!(of(&step(&mut world, &[(0, FIRE)]), EventKind::Disarm).is_empty());
    assert!(step(&mut world, &[(3, ANCHOR)]).is_empty());
}

#[test]
fn a_pistol_reliably_destroys_an_anchor_four_metres_away() {
    // Every spread roll of a standing first shot at the core must connect.
    for counter in 0..200 {
        let mut world = anchored();
        stand(&mut world, 0, 4.0, 0.0);
        world.players[0].as_mut().unwrap().loadout.shot_counter = counter;
        aim(&mut world, 0, Vec3::new(0.0, ANCHOR_HEIGHT, 0.0));
        let events = step(&mut world, &[(0, FIRE)]);
        assert_eq!(of(&events, EventKind::Shot)[0].arg, 1);
        let disarm = of(&events, EventKind::Disarm);
        assert_eq!(disarm.len(), 1, "shot {counter}");
        assert_eq!(disarm[0].pos_cm, [0, 20, 0]);
        assert_eq!(world.tactics().active(world.tick_count).count(), 0);
    }
}

#[test]
fn veil_blocks_sight_not_bullets_and_clears_on_time() {
    let mut world = arena();
    stand(&mut world, 3, 0.0, -8.0);
    let event = step(&mut world, &[(0, VEIL)])[0];
    assert_eq!((event.kind, event.pos_cm), (EventKind::Veil, [0, 125, 200]));
    let set = world.tick_count;
    let (a, b) = (eye(&world, 0), eye(&world, 3));
    let past = Vec3::new(VEIL_RADIUS * 2.0, 1.62, 2.0);
    assert!(world.los(a, b) && !world.sight(a, b) && !world.sight(b, a));
    assert!(world.sight(a, past) && world.sight(past, Vec3::new(6.0, 1.62, -8.0)));
    let inside = Vec3::new(0.0, 1.25, 2.0);
    assert!(!world.sight(inside, inside + Vec3::new(0.1, 0.0, 0.0)));

    aim(&mut world, 0, Vec3::new(0.0, 1.0, -8.0));
    let events = step(&mut world, &[(0, FIRE)]);
    assert_eq!(of(&events, EventKind::HitBody).len(), 1);
    while world.tick_count < set + VEIL_TICKS - 1 {
        step(&mut world, &[]);
    }
    assert!(!world.sight(a, b));
    step(&mut world, &[]);
    assert!(world.sight(a, b));
    assert_eq!(world.operations(), event.encode(), "charge stays spent");
}

/// A bot in slot 1 (ATK) faces the veil thrown by `thrower`; the enemy is slot 3.
fn behind_smoke(thrower: u8, hidden: Vec3) -> (Option<InputCmd>, InputCmd) {
    let mut world = arena();
    assert!(world.set_slot(1, 0, 2, 2));
    // Past the warm-up round.
    world.round.number = 2;
    stand(&mut world, 1, 0.0, 9.0);
    stand(&mut world, 0, 0.0, 10.0);
    stand(&mut world, 3, 0.0, -4.0);
    let mut memory = BotMemory::default();
    while world.tick_count % 8 != 7 {
        world.tick_count += 1;
    }
    let seen = think(&world, 1, &mut memory);
    if thrower == 3 {
        aim(&mut world, 3, Vec3::new(0.0, 1.62, 10.0));
    }
    // Freeze the bot itself while the veil goes out.
    let bot = world.players[1].clone();
    step(&mut world, &[(thrower, VEIL)]);
    world.players[1] = bot;
    assert_eq!(world.tactics().devices().len(), 1);
    world.players[3].as_mut().unwrap().position = hidden;
    assert!(world.los(eye(&world, 1), eye(&world, 3)));
    assert!(!world.sight(eye(&world, 1), eye(&world, 3)));
    (Some(seen), think(&world, 1, &mut memory))
}

#[test]
fn bots_lose_targets_behind_any_veil_and_never_track_through_it() {
    for thrower in [0, 3] {
        let places = [
            Vec3::new(0.0, 0.0, -4.0),
            Vec3::new(1.2, 0.0, -6.0),
            Vec3::new(-1.0, 0.0, -3.0),
        ];
        let commands = places.map(|hidden| behind_smoke(thrower, hidden).1);
        assert!(commands.iter().all(|c| !c.down(FIRE)));
        assert_eq!(commands[0], commands[1], "thrower {thrower}");
        assert_eq!(commands[0], commands[2], "thrower {thrower}");
        // Without smoke the same bot stops to engage.
        assert_eq!(
            behind_smoke(thrower, places[0]).0.unwrap().buttons & !CROUCH,
            0
        );
    }
}

#[test]
fn bots_fire_at_a_defuse_they_hear_in_smoke_without_locating_the_defuser() {
    let shots = |x: f32, defuse: bool| {
        let mut world = arena();
        assert!(world.set_slot(1, 0, 2, 2));
        world.players[0].as_mut().unwrap().hp = 0;
        world.round.number = 2;
        world.round.phase = Phase::BombPlanted;
        world.round.ticks_left = 30 * HZ as u16;
        world.round.bomb.state = BombState::Planted;
        world.round.bomb.carrier = None;
        world.round.bomb.position = Vec3::new(20.0, 0.0, -13.0);
        stand(&mut world, 1, 20.0, -4.0);
        stand(&mut world, 3, 20.0 + x, -13.8);
        world.players[1].as_mut().unwrap().hp = 100;
        aim(&mut world, 3, Vec3::new(20.0, 0.0, -13.0));
        step(&mut world, &[(3, VEIL)]);
        assert_eq!(world.tactics().devices()[0].kind, Gadget::Veil);
        let mut origin = Vec::new();
        for _ in 0..3 * HZ {
            step(&mut world, &[(3, if defuse { USE } else { 0 })]);
            world.players[3].as_mut().unwrap().hp = 100;
            let p = player(&world, 1);
            origin.push((p.yaw, p.pitch, p.loadout.shot_counter));
        }
        origin
    };
    let left = shots(-0.6, true);
    assert!(left.last().unwrap().2 > 0, "pressures the defuse");
    assert_eq!(left, shots(0.6, true), "aim ignores the unseen defuser");
    assert_eq!(shots(0.6, false).last().unwrap().2, 0);
}

#[test]
fn operations_replay_a_round_for_late_joiners() {
    let mut world = anchored();
    let mut log = world.operations();
    stand(&mut world, 0, 5.0, 0.0);
    aim(&mut world, 0, Vec3::new(0.0, ANCHOR_HEIGHT, 0.0));
    for held in [
        [(0, SCAN), (3, 0)],
        [(0, 0), (3, VEIL)],
        [(0, FIRE), (3, 0)],
        [(0, ANCHOR), (3, 0)],
    ] {
        for event in step(&mut world, &held) {
            if (22..=26).contains(&(event.kind as u8)) && event.kind != EventKind::Reveal {
                log.extend(event.encode());
            }
        }
    }
    assert_eq!(world.operations(), log);
    let kinds: Vec<_> = unpack(&log).iter().map(|e| e.kind).collect();
    use EventKind::{Anchor, Disarm, Scan, Veil};
    assert_eq!(kinds, [Anchor, Scan, Veil, Disarm, Anchor]);
    // Expired devices stay listed with their original ticks.
    for _ in 0..VEIL_TICKS + 10 {
        step(&mut world, &[]);
    }
    assert_eq!(world.operations(), log);
    assert_eq!(world.tactics().active(world.tick_count).count(), 1);
}

#[test]
fn charges_survive_slot_changes_and_reset_at_buy_time() {
    let spent = |world: &World, slot| {
        Gadget::ALL
            .into_iter()
            .filter(|&kind| !world.tactics().available(slot, kind))
            .count()
    };
    let mut world = anchored();
    step(&mut world, &[(3, 0)]);
    step(&mut world, &[(3, SCAN)]);
    assert_eq!(spent(&world, 3), 2);
    // Bot takeover and back.
    assert!(world.set_slot(3, 1, 2, 2) && world.set_slot(3, 1, 1, 1));
    assert_eq!(spent(&world, 3), 2);
    assert_eq!(world.tactics().active(world.tick_count).count(), 2);
    assert!(world.take_events().is_empty());
    // Changing sides withdraws the sensors so their intel cannot switch teams.
    assert!(world.set_slot(3, 0, 1, 1));
    let events = unpack(&world.take_events());
    assert_eq!((events.len(), events[0].kind), (1, EventKind::Disarm));
    assert_eq!((events[0].slot_a, events[0].slot_b), (3, NONE));
    assert_eq!(world.tactics().active(world.tick_count).count(), 0);
    assert!(world.set_slot(3, 0, 0, 0) && world.set_slot(3, 1, 1, 1));
    assert_eq!(spent(&world, 3), 2, "rejoining does not refill");
    assert!(world.take_events().is_empty());

    // Host resume restarts the round's buy time.
    let checkpoint = world.checkpoint();
    let mut resumed = World::with_defaults(1);
    assert!(resumed.set_operations(true) && resumed.resume(&checkpoint));
    assert!(resumed.tactics().enabled() && resumed.operations().is_empty());
    assert!(world.resume(&checkpoint));
    assert_eq!((spent(&world, 3), world.operations().len()), (0, 0));

    // Every new buy phase refills: next round, halftime and a new match.
    for (number, phase) in [
        (1, Phase::RoundEnd),
        (6, Phase::RoundEnd),
        (9, Phase::MatchEnd),
    ] {
        let mut world = anchored();
        world.round.number = number;
        world.round.scores = [number - 1, 0];
        if number == 6 {
            world.round.scores = [3, 2];
        }
        world.round.phase = phase;
        world.round.outcome = Some((Team::Atk, Reason::Elimination));
        world.round.ticks_left = 1;
        assert_eq!(spent(&world, 3), 1);
        step(&mut world, &[]);
        assert_eq!(world.round.phase, Phase::Buy);
        assert_eq!((spent(&world, 3), world.operations().len()), (0, 0));
        assert!(world.tactics().enabled());
    }
}

#[test]
fn hashes_cover_tactics_and_agree_between_host_and_replica() {
    let host = World::with_defaults(7);
    let replica = Replica::new(DEFAULT_JSON, DE_MIST_JSON, 7).unwrap();
    assert_eq!(host.content_hash(), replica.content_hash());
    let previous = fnv1a32_continue(
        fnv1a32_continue(fnv1a32(DEFAULT_JSON.as_bytes()), DE_MIST_JSON.as_bytes()),
        &[PROTO],
    );
    assert_ne!(host.content_hash(), previous, "older builds must not mix");

    let mut toggled = World::with_defaults(7);
    assert!(toggled.set_operations(true));
    assert_ne!(toggled.state_hash(), host.state_hash());
    // Identical poses and inputs, different device state.
    let (mut a, mut b) = (anchored(), anchored());
    assert_eq!(a.state_hash(), b.state_hash());
    step(&mut a, &[(3, 0)]);
    step(&mut b, &[(3, 0)]);
    assert_eq!(a.state_hash(), b.state_hash());
    a.operations();
    assert_eq!(a.state_hash(), b.state_hash());
}

#[test]
fn replicas_accept_snapshots_and_send_input_with_gadget_buttons() {
    let mut world = World::with_defaults(7);
    assert!(world.set_operations(true));
    assert!(world.set_slot(0, 0, 1, 1) && world.set_slot(3, 1, 1, 1));
    go_live(&mut world);
    let mut replica = Replica::new(DEFAULT_JSON, DE_MIST_JSON, 7).unwrap();
    assert!(replica.apply_snapshot(&world.snapshot(0)));
    for buttons in [FORWARD, FORWARD | SCAN | VEIL, ANCHOR | FIRE] {
        let cmd = InputCmd {
            seq: world.tick_count + 1,
            buttons,
            view_tick: world.tick_count,
            ..InputCmd::default()
        };
        assert!(world.push_input(0, &replica.local_input(&cmd.encode())));
        replica.tick();
        world.tick();
        let snapshot = world.snapshot(0);
        let local = Snapshot::decode(&snapshot).unwrap().local;
        assert_eq!(local.prev_buttons, buttons);
        assert!(replica.apply_snapshot(&snapshot));
    }
    let kinds: Vec<_> = world.tactics().devices().iter().map(|d| d.kind).collect();
    assert_eq!(kinds, [Gadget::Scan, Gadget::Anchor]);
    assert_eq!(replica.take_predicted_shots().len(), 5);
}

#[test]
fn defenders_rotate_on_a_teammates_anchor_reveal() {
    let rotation = |buttons: u16| {
        let mut world = World::with_defaults(11);
        assert!(world.set_operations(true));
        assert!(world.set_slot(0, 0, 1, 1) && world.set_slot(3, 1, 1, 1));
        assert!(world.set_slot(4, 1, 2, 1) && world.set_slot(5, 1, 2, 1));
        go_live(&mut world);
        // The sensor watches the west lane, far beyond hearing range of the bots.
        stand(&mut world, 3, -20.0, 13.0);
        world.players[3].as_mut().unwrap().yaw = 32768;
        stand(&mut world, 0, -20.0, 19.0);
        assert_eq!(step(&mut world, &[(3, ANCHOR)])[0].kind, EventKind::Anchor);
        stand(&mut world, 3, 24.0, 22.0);
        let mut reveals = 0;
        for _ in 0..HZ {
            world.players[0].as_mut().unwrap().position = Vec3::new(-20.0, 0.0, 18.0);
            reveals += of(&step(&mut world, &[(0, buttons)]), EventKind::Reveal).len();
        }
        let bots: Vec<_> = [4, 5].map(|i| player(&world, i).position).into();
        (reveals, bots)
    };
    let (quiet, still) = rotation(FORWARD | WALK);
    let (found, moved) = rotation(FORWARD);
    assert_eq!((quiet, found), (0, 1));
    assert_ne!(still, moved);
}

#[test]
fn unseen_silent_enemies_never_change_bot_utility() {
    // Same opening with the lone human attacker parked in different closed spots.
    let opening = |x: f32, z: f32| {
        let mut world = World::with_defaults(5);
        assert!(world.set_operations(true));
        assert!(world.set_slot(0, 0, 1, 1));
        for slot in 3..6 {
            assert!(world.set_slot(slot, 1, 2, 2));
        }
        world.round.number = 2;
        go_live(&mut world);
        stand(&mut world, 0, x, z);
        let mut log = Vec::new();
        for _ in 0..12 * HZ {
            let events = step(&mut world, &[]);
            for slot in 3..6 {
                assert!(!world.los(eye(&world, 0), eye(&world, slot)));
            }
            log.extend(events.into_iter().filter(|e| e.slot_a >= 3));
        }
        log
    };
    let log = opening(-9.0, 22.0);
    assert!(!of(&log, EventKind::Anchor).is_empty());
    assert_eq!(log, opening(9.0, 22.0));
}

#[test]
fn bot_matches_with_tactics_are_varied_deterministic_and_finish() {
    let mut used = [[0; 3]; 2];
    let (mut reveals, mut disarms) = (0, 0);
    for seed in [2, 24] {
        let m = play(seed);
        assert_eq!(m, play(seed), "seed {seed}");
        assert_eq!(m.score.into_iter().max(), Some(7));
        assert_eq!(m.timeouts(), 0, "seed {seed}");
        assert!(m.blocked < HZ, "seed {seed}");
        assert!(m.earliest > 2 * HZ, "seed {seed}: utility dumped at spawn");
        for (sum, n) in used.iter_mut().flatten().zip(m.used.iter().flatten()) {
            *sum += n;
        }
        reveals += m.reveals;
        disarms += m.disarms;
    }
    assert!(used.iter().flatten().all(|&n| n > 0), "{used:?}");
    assert!(reveals > 0 && disarms > 0, "{reveals} {disarms}");
}

/// One bot match with tactical rules on.
#[derive(Debug, Default, PartialEq)]
struct Match {
    seed: u32,
    ticks: u32,
    score: [u8; 2],
    /// Live ticks, winner and reason per round.
    rounds: Vec<(u32, Team, Reason)>,
    plants: u32,
    defuses: u32,
    explosions: u32,
    kills: u32,
    /// Deployments by gadget, reveals, disarms.
    used: [[u32; 3]; 2],
    reveals: u32,
    disarms: u32,
    /// Earliest deployment after going live, in ticks.
    earliest: u32,
    /// Longest push into an obstacle, in ticks.
    blocked: u32,
    events_hash: u32,
    final_hash: u32,
}

impl Match {
    fn timeouts(&self) -> usize {
        self.rounds.iter().filter(|r| r.2 == Reason::Time).count()
    }
}

fn play(seed: u32) -> Match {
    let mut world = World::with_defaults(seed);
    assert!(world.set_operations(true));
    for slot in 0..6 {
        assert!(world.set_slot(slot, slot / 3, 2, 1));
    }
    let mut result = Match {
        seed,
        earliest: u32::MAX,
        events_hash: FNV_OFFSET,
        ..Match::default()
    };
    let mut live = 0;
    let mut blocked = [0; 6];
    while world.round.phase != Phase::MatchEnd {
        assert!(world.tick_count < 13 * 152 * HZ, "seed {seed}");
        let phase = world.round.phase;
        world.tick();
        let events: Vec<Event> = world.drain_events().collect();
        for event in events {
            result.events_hash = fnv1a32_continue(result.events_hash, &event.encode());
            let gadget = match event.kind {
                EventKind::Planted => {
                    result.plants += 1;
                    continue;
                }
                EventKind::Defused => {
                    result.defuses += 1;
                    continue;
                }
                EventKind::Exploded => {
                    result.explosions += 1;
                    continue;
                }
                EventKind::Kill => {
                    result.kills += 1;
                    continue;
                }
                EventKind::Reveal => {
                    result.reveals += 1;
                    continue;
                }
                EventKind::Disarm => {
                    result.disarms += 1;
                    continue;
                }
                EventKind::Scan => Gadget::Scan,
                EventKind::Veil => Gadget::Veil,
                EventKind::Anchor => Gadget::Anchor,
                _ => continue,
            };
            let owner = player(&world, usize::from(event.slot_a));
            result.used[owner.team as usize][gadget as usize] += 1;
            result.earliest = result.earliest.min(live);
        }
        if phase == Phase::Buy {
            blocked.fill(0);
        }
        if !matches!(phase, Phase::Live | Phase::BombPlanted) {
            continue;
        }
        live += 1;
        for (stuck, p) in blocked.iter_mut().zip(world.players.iter().flatten()) {
            let pushing = p.alive()
                && p.prev_buttons & (FORWARD | LEFT | RIGHT | BACK) != 0
                && p.velocity.horizontal().length() < 0.05;
            *stuck = if pushing { *stuck + 1 } else { 0 };
            result.blocked = result.blocked.max(*stuck);
        }
        if world.round.phase == Phase::RoundEnd {
            let (team, reason) = world.round.outcome.unwrap();
            result.rounds.push((live, team, reason));
            live = 0;
        }
    }
    result.ticks = world.tick_count;
    result.score = world.round.scores;
    result.final_hash = world.state_hash();
    result
}

/// Reproducible stress run with tactical rules on; seeds 1..=TACTICS_MATCHES.
/// TACTICS_MATCHES=200 cargo test --release -p cs-core --test tactics -- --ignored --nocapture
#[test]
#[ignore = "bot match stress run"]
fn tactics_stress() {
    let matches: u32 = std::env::var("TACTICS_MATCHES")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(40);
    let started = std::time::Instant::now();
    let mut results = Vec::new();
    println!("seed score rounds match_s atk def elim time boom defuse plants kills scan veil anchor reveal disarm slowest_round_s wall_ms");
    for seed in 1..=matches {
        let clock = std::time::Instant::now();
        let m = play(seed);
        let count = |reason| m.rounds.iter().filter(|r| r.2 == reason).count();
        let atk = m.rounds.iter().filter(|r| r.1 == Team::Atk).count();
        let used: Vec<_> = (0..3).map(|g| m.used[0][g] + m.used[1][g]).collect();
        println!(
            "{seed} {}-{} {} {:.0} {atk} {} {} {} {} {} {} {} {} {} {} {} {} {:.1} {}",
            m.score[0],
            m.score[1],
            m.rounds.len(),
            m.ticks as f32 / HZ as f32,
            m.rounds.len() - atk,
            count(Reason::Elimination),
            count(Reason::Time),
            count(Reason::Explosion),
            count(Reason::Defuse),
            m.plants,
            m.kills,
            used[0],
            used[1],
            used[2],
            m.reveals,
            m.disarms,
            m.rounds.iter().map(|r| r.0).max().unwrap() as f32 / HZ as f32,
            clock.elapsed().as_millis(),
        );
        assert!(m.blocked < HZ, "seed {seed}: stuck for {} ticks", m.blocked);
        results.push(m);
    }
    let sum = |f: fn(&Match) -> u32| results.iter().map(f).sum::<u32>();
    let rounds = sum(|m| m.rounds.len() as u32);
    let atk = sum(|m| m.rounds.iter().filter(|r| r.1 == Team::Atk).count() as u32);
    let live = sum(|m| m.rounds.iter().map(|r| r.0).sum());
    let used = [0, 1].map(|t| [0, 1, 2].map(|g| results.iter().map(|m| m.used[t][g]).sum::<u32>()));
    println!(
        "{matches} matches, {rounds} rounds, ATK {atk} / DEF {}, {} plants, {} defuses, {} explosions, {} timeouts, avg round {:.1}s, used [scan, veil, anchor] ATK {:?} DEF {:?}, {} reveals, {} disarms, earliest {} ticks, wall {:.2?}",
        rounds - atk,
        sum(|m| m.plants),
        sum(|m| m.defuses),
        sum(|m| m.explosions),
        sum(|m| m.timeouts() as u32),
        live as f32 / rounds as f32 / HZ as f32,
        used[0],
        used[1],
        sum(|m| m.reveals),
        sum(|m| m.disarms),
        results.iter().map(|m| m.earliest).min().unwrap(),
        started.elapsed(),
    );
}
