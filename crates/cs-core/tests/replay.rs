use cs_core::{
    map::DE_MIST_JSON,
    math::{Vec3, HZ},
    params::DEFAULT_JSON,
    player::{InputCmd, FIRE, FORWARD, RIGHT, WALK},
    round::Phase,
    wire::{EventKind, Snapshot, FAST_FORWARD_FLAG},
    world::World,
};

fn roster(seed: u32, human: bool) -> World {
    let mut world = World::with_defaults(seed);
    assert!(world.set_solo(true));
    for slot in 0..6 {
        assert!(world.set_slot(slot, slot / 3, if human && slot == 0 { 1 } else { 2 }, 1));
    }
    world
}

#[test]
fn a_windows_host_can_resume_a_pages_match_and_still_reject_changed_rules() {
    let params = DEFAULT_JSON.replace("\r\n", "\n");
    let map = DE_MIST_JSON.replace("\r\n", "\n");
    let mut pages = World::new(&params, &map, 2619).unwrap();
    let mut windows = World::new(
        &params.replace('\n', "\r\n"),
        &map.replace('\n', "\r\n"),
        2619,
    )
    .unwrap();
    for world in [&mut pages, &mut windows] {
        assert!(world.set_operations(true));
        assert!(world.set_slot(0, 0, 1, 1));
    }
    assert_eq!(pages.content_hash(), windows.content_hash());
    assert_eq!(pages.state_hash(), windows.state_hash());
    assert!(windows.resume(&pages.checkpoint()));

    let mut changed = World::new(&params.replace("15.24", "15.25"), &map, 2619).unwrap();
    assert!(changed.set_operations(true));
    assert_ne!(pages.content_hash(), changed.content_hash());
    assert!(!changed.resume(&pages.checkpoint()));
}

#[test]
fn i16_tick_hash_is_independent_of_observation() {
    let mut observed = roster(17, true);
    let mut control = roster(17, true);
    for tick in 1..=1_500 {
        let input = InputCmd {
            seq: tick,
            buttons: match tick % 160 {
                0..=79 => FORWARD,
                80..=119 => WALK | RIGHT,
                _ => FIRE,
            },
            yaw: (tick * 9) as u16,
            view_tick: tick - 1,
            ..InputCmd::default()
        };
        assert_eq!(
            observed.push_local_input(0, input),
            control.push_local_input(0, input)
        );
        assert!(observed.view(0, (tick % 13) as f32 / 13.0));
        assert!(!observed.view_bytes().is_empty());
        assert!(!observed.snapshot(0).is_empty());
        let _ = observed.los(Vec3::new(1.0, 1.6, 4.0), Vec3::new(-6.0, 1.6, -4.0));
        assert!(!observed.checkpoint().is_empty());
        observed.tick();
        control.tick();
        observed.take_events();
        assert_eq!(observed.state_hash(), control.state_hash(), "tick {tick}");
    }
}

#[test]
fn i18_first_to_seven_counts_every_round_once_and_rematches() {
    let mut world = roster(9, false);
    let (rounds, _, _) = finish_match(&mut world);
    assert!((7..=13).contains(&rounds));
    let wait = world.round.ticks_left;
    for _ in 0..wait {
        world.tick();
    }
    assert_eq!(world.round.phase, Phase::Buy);
    assert_eq!(world.round.number, 1);
    assert_eq!(world.round.scores, [0, 0]);
    assert_eq!(
        world.players.iter().flatten().filter(|p| p.alive()).count(),
        6
    );
}

#[test]
fn i20_twenty_bot_matches_finish_within_every_round_budget() {
    let mut activity = [0; 4];
    let mut longest = 0;
    let mut rounds = 0;
    for seed in 1..=20 {
        let (ended, ticks, counts) = finish_match(&mut roster(seed, false));
        longest = longest.max(ticks);
        rounds += u32::from(ended);
        assert!(
            counts[0] > 0 && counts[1] > 0,
            "seed {seed}: bots never fought"
        );
        for (sum, count) in activity.iter_mut().zip(counts) {
            *sum += count;
        }
    }
    assert!(
        activity[2] > 0 && activity[3] > 0,
        "no completed plant/defuse: {activity:?}"
    );
    println!(
        "20 matches, {rounds} rounds, longest {longest} ticks, {} plants, {} defuses",
        activity[2], activity[3]
    );
}

#[test]
fn solo_fast_forward_and_spectating_follow_living_players() {
    let mut world = roster(22, true);
    assert!(world.command(0, 2, 0));
    world.tick();
    assert!(!world.fast_forward);

    world.players[0].as_mut().unwrap().hp = 0;
    world.tick();
    assert!(world.view(0, 1.0));
    let view = Snapshot::decode(world.view_bytes()).unwrap();
    assert_ne!(view.header.flags & FAST_FORWARD_FLAG, 0);
    assert_eq!(view.view.unwrap().spectate_slot, 1);

    for slot in [1, 2] {
        world.players[slot].as_mut().unwrap().hp = 0;
    }
    world.tick();
    assert!(world.view(0, 1.0));
    let view = Snapshot::decode(world.view_bytes()).unwrap();
    assert_eq!(view.view.unwrap().spectate_slot, 3);
    assert_eq!(world.round.phase, Phase::RoundEnd);

    for _ in 0..world.round.ticks_left {
        world.tick();
    }
    assert_eq!(world.round.phase, Phase::Buy);
    assert!(world.players[0].as_ref().unwrap().alive());
    assert!(!world.fast_forward);
}

fn finish_match(world: &mut World) -> (u8, u32, [usize; 4]) {
    let limit = 140 * HZ + 1;
    let max_rounds = 13;
    let tick_budget = max_rounds * (limit + 12 * HZ);
    let mut live_and_bomb = 0;
    let mut longest = 0;
    let mut ended = 0;
    let mut activity = [0; 4];
    for _ in 0..tick_budget {
        let before = world.round.phase;
        if matches!(before, Phase::Live | Phase::BombPlanted) {
            live_and_bomb += 1;
            assert!(
                live_and_bomb <= limit,
                "seed {} round {} exceeded {limit} ticks",
                world.seed,
                world.round.number
            );
        }
        world.tick();
        for event in world.drain_events() {
            let index = match event.kind {
                EventKind::Shot => 0,
                EventKind::Kill => 1,
                EventKind::Planted => 2,
                EventKind::Defused => 3,
                _ => continue,
            };
            activity[index] += 1;
        }
        if world.round.phase == Phase::RoundEnd && before != Phase::RoundEnd {
            assert!(live_and_bomb > 0);
            longest = longest.max(live_and_bomb);
            live_and_bomb = 0;
            ended += 1;
            assert_eq!(world.round.number, ended);
        }
        assert_eq!(world.round.scores.iter().sum::<u8>(), ended);
        if world.round.phase == Phase::MatchEnd {
            assert_eq!(world.round.scores.into_iter().max(), Some(7));
            return (ended, longest, activity);
        }
    }
    panic!(
        "seed {} did not finish within {tick_budget} ticks",
        world.seed
    );
}
