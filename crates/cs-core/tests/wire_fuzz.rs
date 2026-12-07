use cs_core::{
    math::{fnv1a32, Pcg32, Vec3},
    params::{Params, DEFAULT_JSON},
    player::{InputCmd, BUTTON_MASK, FIRE},
    wire::{self, Checkpoint, Command, Event, EventKind, Snapshot, MAX_SNAPSHOT_LEN, MAX_VIEW_LEN},
    world::World,
};

#[test]
fn i21_input_and_event_known_little_endian_values_round_trip() {
    let input = InputCmd {
        seq: 0x1234_5678,
        buttons: FIRE,
        yaw: 0xabcd,
        pitch: -2,
        weapon_sel: 3,
        view_tick: 0x8765_4321,
    };
    let expected = [
        0x78, 0x56, 0x34, 0x12, 0x80, 0x00, 0xcd, 0xab, 0xfe, 0xff, 3, 0, 0x21, 0x43, 0x65, 0x87,
    ];
    assert_eq!(input.encode(), expected);
    assert_eq!(InputCmd::decode(&expected), Some(input));
    let event = Event {
        kind: EventKind::HitHead,
        slot_a: 2,
        slot_b: 3,
        arg: 105,
        pos_cm: [-2, 512, -512],
        tick_lo: 0xbaba,
    };
    let expected = [65, 2, 3, 105, 0xfe, 0xff, 0, 2, 0, 0xfe, 0xba, 0xba];
    assert_eq!(event.encode(), expected);
    assert_eq!(Event::decode(&expected), Some(event));
    assert!(event.visible_to(2) && event.visible_to(3) && !event.visible_to(4));
    assert_eq!(
        Command::decode_packet(&[4, 1, 1, 10]),
        Some(Command::Buy(10))
    );
}

#[test]
fn i21_input_boundary_validation_and_queue_acknowledgements() {
    let mut world = World::with_defaults(3);
    assert!(world.set_slot(0, 0, 1, 0));
    let command = |seq| InputCmd {
        seq,
        buttons: BUTTON_MASK,
        yaw: u16::MAX,
        pitch: -32767,
        weapon_sel: 3,
        view_tick: u32::MAX,
    };
    for (index, byte) in [(5, 0x80), (8, 0), (10, 4), (11, 1)] {
        let mut bytes = command(1).encode();
        bytes[index] = byte;
        assert_eq!(
            InputCmd::decode(&bytes),
            None,
            "accepted bad byte at {index}"
        );
    }
    let packet = |seq| {
        wire::encode_input_packet(&[command(seq), command(seq + 1), command(seq + 2)]).unwrap()
    };
    let first = packet(1);
    assert_eq!(
        wire::decode_input_packet(&first).unwrap(),
        [command(1), command(2), command(3)]
    );
    assert!(world.push_input(0, &first));
    assert!(!world.push_input(0, &first));
    assert!(!world.push_input(255, &first));
    let descending = wire::encode_input_packet(&[command(8), command(7)]).unwrap();
    assert!(!world.push_input(0, &descending));
    let overlapping = packet(3);
    assert!(world.push_input(0, &overlapping));
    assert!(world.push_input(0, &packet(6)));
    world.tick();
    assert_eq!(
        Snapshot::decode(&world.snapshot(0)).unwrap().header.ack_seq,
        7
    );
    world.tick();
    assert_eq!(
        Snapshot::decode(&world.snapshot(0)).unwrap().header.ack_seq,
        8
    );
    assert!(!world.push_input(0, &overlapping));

    let mut packet = first.clone();
    packet[3] = 1;
    assert!(!world.push_input(0, &packet));
    assert!(!world.push_input(0, &first[..first.len() - 1]));
    assert!(wire::encode_input_packet(&[]).is_none());
}

#[test]
fn i21_snapshot_view_and_checkpoint_round_trip_at_maximum_roster_size() {
    let mut params = Params::from_json(DEFAULT_JSON).unwrap();
    params.round.team_size = 5;
    let params_json = serde_json::to_string(&params).unwrap();
    let map_json = cs_core::map::DE_MIST_JSON;
    let mut world = World::new(&params_json, map_json, u32::MAX).unwrap();
    for slot in 0..10 {
        assert!(world.set_slot(slot, slot % 2, 1 + slot % 2, 0));
    }
    let snapshot = world.snapshot(2);
    assert_eq!(snapshot.len(), MAX_SNAPSHOT_LEN);
    let decoded = Snapshot::decode_for_map(&snapshot, &world.map).unwrap();
    assert_eq!(decoded.encode(), snapshot);
    assert_eq!(decoded.players.len(), 10);
    assert_eq!(decoded.header.local_slot, 2);
    assert_eq!(
        decoded.local.position,
        world.players[2].as_ref().unwrap().position
    );

    let ptr = world.view_ptr();
    let hash = world.state_hash();
    assert!(world.view(2, 0.5));
    assert_eq!(world.view_len(), MAX_VIEW_LEN);
    let view = Snapshot::decode_for_map(world.view_bytes(), &world.map).unwrap();
    assert_eq!(view.encode(), world.view_bytes());
    assert!(view.view.is_some());
    assert!(!world.view(2, f32::NAN));
    assert!(world.view(9, 5.0));
    assert_eq!(world.view_ptr(), ptr);
    assert_eq!(world.state_hash(), hash);

    let bytes = world.checkpoint();
    assert!(bytes.len() <= 512);
    let checkpoint = Checkpoint::decode(&bytes).unwrap();
    assert_eq!(checkpoint.encode(), bytes);
    assert_eq!(checkpoint.players.len(), 10);
    let mut resumed = World::new(&params_json, map_json, 1).unwrap();
    assert!(resumed.resume(&bytes));
    assert_eq!(resumed.seed, u32::MAX);
    assert_eq!(resumed.epoch, 1);

    let layout: serde_json::Value = serde_json::from_str(&wire::layout_json()).unwrap();
    assert_eq!(layout["input"]["pitch"], 8);
    assert_eq!(layout["local"]["prevButtons"], 42);
    assert_eq!(layout["maxViewLen"], 276);
}

#[test]
fn i21_malformed_snapshot_and_checkpoint_fields_are_rejected() {
    let mut world = World::with_defaults(3);
    assert!(world.set_slot(0, 0, 1, 0));
    assert!(world.set_slot(1, 1, 1, 0));
    let snapshot = world.snapshot(0);
    for (offset, value) in [
        (1, 2),
        (2, 0x80),
        (3, 11),
        (12, 5),
        (18, 5),
        (30, 10),
        (32 + 17, 1),
        (32 + 18, 0),
        (32 + 12, 101),
        (32 + 13, 5),
    ] {
        let mut malformed = snapshot.clone();
        malformed[offset] = value;
        assert!(Snapshot::decode(&malformed).is_none(), "offset {offset}");
    }
    let mut data = Snapshot::decode(&snapshot).unwrap();
    data.local.velocity = Vec3::new(f32::NAN, 0.0, 0.0);
    assert!(Snapshot::decode(&data.encode()).is_none());
    let mut data = Snapshot::decode(&snapshot).unwrap();
    data.local.position.x = 1e9;
    assert!(Snapshot::decode_for_map(&data.encode(), &world.map).is_none());

    let checkpoint = world.checkpoint();
    for (offset, value) in [
        (2, 11),
        (16, 2),
        (22, 1),
        (24, 10),
        (25, 2),
        (26, 0),
        (28, 5),
        (31, 101),
    ] {
        let mut malformed = checkpoint.clone();
        malformed[offset] = value;
        let tail = malformed.len() - 4;
        let checksum = fnv1a32(&malformed[..tail]).to_le_bytes();
        malformed[tail..].copy_from_slice(&checksum);
        let before = world.state_hash();
        assert!(Checkpoint::decode(&malformed).is_none(), "offset {offset}");
        assert!(!world.resume(&malformed));
        assert_eq!(world.state_hash(), before);
    }
    let mut foreign = Checkpoint::decode(&checkpoint).unwrap();
    foreign.content_hash ^= 1;
    assert!(!world.resume(&foreign.encode()));
    assert!(!world.command(255, 2, 0));
    assert!(!world.command(0, 2, 1));
    assert!(!world.command(0, 1, 255));
}

#[test]
fn i21_deterministic_random_garbage_and_all_truncations_never_panic() {
    let mut rng = Pcg32::new(0xfedc_ba98);
    let mut world = World::with_defaults(3);
    assert!(world.set_slot(0, 0, 1, 0));
    let checkpoint = world.checkpoint();
    let snapshot = world.snapshot(0);
    for length in 0..checkpoint.len() {
        assert!(!world.resume(&checkpoint[..length]));
    }
    for length in 0..snapshot.len() {
        assert!(Snapshot::decode(&snapshot[..length]).is_none());
    }
    for k in 0..5_000 {
        let size = if k < 600 {
            k
        } else {
            rng.next_u32() as usize % 600
        };
        let bytes: Vec<_> = (0..size).map(|_| rng.next_u32() as u8).collect();
        if let Some(value) = InputCmd::decode(&bytes) {
            assert_eq!(value.encode().as_slice(), bytes);
        }
        if let Some(value) = Event::decode(&bytes) {
            assert_eq!(value.encode().as_slice(), bytes);
        }
        assert!(Snapshot::decode(&bytes).is_none());
        assert!(Checkpoint::decode(&bytes).is_none());
        assert!(!world.resume(&bytes));
        assert!(!world.push_input(0, &bytes));
        assert!(Command::decode_packet(&bytes).is_none());
    }
}
