use cs_core::{
    bot::{think, BotMemory},
    math::{fnv1a32_continue, Vec3, FNV_OFFSET, HZ},
    player::{InputCmd, BACK, FIRE, FORWARD, LEFT, RIGHT},
    round::{Phase, Reason, Team},
    wire::EventKind,
    world::World,
};

#[derive(Debug, Default, PartialEq)]
struct Match {
    ticks: u32,
    score: [u8; 2],
    rounds: Vec<(u32, Team, Reason)>,
    plants: [u32; 2],
    defuses: u32,
    explosions: u32,
    pickups: u32,
    kills: u32,
    shots: u32,
    overlap: u32,
    blocked: u32,
    events_hash: u32,
    final_hash: u32,
}

fn check_spawns(world: &World) {
    for slot in 0..6 {
        let p = world.players[slot].as_ref().unwrap();
        let attacking = (slot < 3) == (world.round.number <= 6);
        let spawns = &world.map.spawns;
        let [x, z] = if attacking { spawns.atk } else { spawns.def }[slot % 3];
        assert_eq!(p.team == Team::Atk, attacking);
        assert_eq!(p.position, Vec3::new(x, 0.0, z));
        assert_eq!(p.velocity, Vec3::ZERO);
        assert_eq!(p.hp, 100);
    }
}

fn play(seed: u32) -> Match {
    let mut world = World::with_defaults(seed);
    for slot in 0..6 {
        assert!(world.set_slot(slot, slot / 3, 2, 1));
    }
    let mut result = Match {
        events_hash: FNV_OFFSET,
        ..Match::default()
    };
    let mut live = 0;
    let mut blocked = [0; 6];
    while world.round.phase != Phase::MatchEnd {
        assert!(world.tick_count < 13 * 152 * HZ, "seed {seed}");
        let phase = world.round.phase;
        world.tick();
        for event in world.drain_events() {
            result.events_hash = fnv1a32_continue(result.events_hash, &event.encode());
            match event.kind {
                EventKind::Planted => result.plants[usize::from(event.pos_cm[0] < 0)] += 1,
                EventKind::Defused => result.defuses += 1,
                EventKind::Exploded => result.explosions += 1,
                EventKind::BombPicked => result.pickups += 1,
                EventKind::Kill => result.kills += 1,
                EventKind::Shot => result.shots += 1,
                _ => (),
            }
        }
        if phase == Phase::Buy && world.round.phase == Phase::Live {
            check_spawns(&world);
            blocked.fill(0);
        }
        if !matches!(phase, Phase::Live | Phase::BombPlanted) {
            continue;
        }
        live += 1;
        // Distinguish intentional holds from continuous movement into a wall.
        let mut overlap = false;
        for (i, p) in world.players.iter().flatten().enumerate() {
            blocked[i] = if p.alive()
                && p.prev_buttons & (FORWARD | LEFT | RIGHT | BACK) != 0
                && p.velocity.horizontal().length() < 0.05
            {
                blocked[i] + 1
            } else {
                0
            };
            result.blocked = result.blocked.max(blocked[i]);
            overlap |= p.alive()
                && world.players[..i].iter().flatten().any(|q| {
                    q.alive()
                        && q.team == p.team
                        && (p.position - q.position).length()
                            < 2.0 * world.params.movement.half_width
                });
        }
        result.overlap += u32::from(overlap);
        if world.round.phase == Phase::RoundEnd {
            let (team, reason) = world.round.outcome.unwrap();
            result.rounds.push((live, team, reason));
            assert_eq!(world.round.number as usize, result.rounds.len());
            live = 0;
        }
    }
    result.score = world.round.scores;
    result.ticks = world.tick_count;
    result.final_hash = world.state_hash();
    assert_eq!(result.score.into_iter().max(), Some(7));
    assert_eq!(
        result.score.iter().sum::<u8>() as usize,
        result.rounds.len()
    );
    assert!(
        result.kills > 0 && result.shots >= result.kills,
        "seed {seed}"
    );
    result
}

#[test]
fn online_matches_replay_the_same_events_and_outcomes() {
    // Includes the former dropped-bomb loop and blade standoff cases.
    for seed in [11, 40, 89] {
        let first = play(seed);
        println!("seed {seed}: {first:?}");
        assert_eq!(first, play(seed), "seed {seed}");
        assert!(first.blocked < HZ, "seed {seed}");
        assert!(
            first.pickups > 0 && first.plants.iter().all(|&n| n > 0),
            "seed {seed}"
        );
        assert!(first.defuses + first.explosions > 0, "seed {seed}");
        assert!(
            first.rounds.iter().all(|r| r.2 != Reason::Time),
            "seed {seed}"
        );
    }
}

// cargo test --release -p cs-core --test arena -- --ignored --nocapture
#[test]
#[ignore = "full online arena benchmark"]
fn online_arena_benchmark() {
    let (mut rounds, mut attacks, mut live, mut overlap, mut total) = (0, 0, 0, 0, 0);
    let (mut plants, mut defuses, mut pickups) = ([0, 0], 0, 0);
    for seed in 1..=20 {
        let m = play(seed);
        println!("seed {seed}: {m:?}");
        total += m.ticks;
        assert!(m.blocked < HZ, "seed {seed}");
        for (ticks, winner, reason) in m.rounds {
            assert_ne!(reason, Reason::Time, "seed {seed}");
            rounds += 1;
            attacks += u32::from(winner == Team::Atk);
            live += ticks;
        }
        overlap += m.overlap;
        plants[0] += m.plants[0];
        plants[1] += m.plants[1];
        defuses += m.defuses;
        pickups += m.pickups;
    }
    assert!(attacks * 3 > rounds && attacks * 3 < rounds * 2);
    assert!(
        overlap * 8 < live,
        "{overlap}/{live} ticks with overlapping teammates"
    );
    assert!(plants.iter().all(|&count| count > 10) && defuses > 10 && pickups > 10);
    println!("{rounds} rounds, {attacks} ATK, {total} total ticks, {live} live ticks, {overlap} overlapping, {plants:?} plants, {defuses} defuses, {pickups} pickups");
}

#[test]
fn silent_enemy_behind_cover_cannot_steer_aim_or_reload_retreat() {
    let after_contact = |x: f32, reload: bool| {
        let mut world = World::with_defaults(11);
        assert!(world.set_slot(0, 0, 2, 1));
        assert!(world.set_slot(3, 1, 1, 1));
        world.round.phase = Phase::Live;
        world.players[0].as_mut().unwrap().position = Vec3::new(0.0, 0.0, 10.0);
        world.players[3].as_mut().unwrap().position = Vec3::new(0.0, 0.0, 5.0);
        let mut memory = BotMemory::default();
        let initial = think(&world, 0, &mut memory);
        assert_eq!(initial.buttons, 0, "must stop on contact before firing");
        world.tick_count += 1;
        world.players[0].as_mut().unwrap().loadout.reload_left = u8::from(reload);
        world.players[3].as_mut().unwrap().position = Vec3::new(x, 0.0, 5.0);
        let eye = |slot: usize| {
            world.players[slot]
                .as_ref()
                .unwrap()
                .eye(&world.params.movement)
        };
        assert!(!world.los(eye(0), eye(3)));
        let cmd = think(&world, 0, &mut memory);
        assert!(!cmd.down(FIRE));
        cmd
    };
    for reload in [false, true] {
        assert_eq!(after_contact(-19.25, reload), after_contact(19.25, reload));
    }
}

#[test]
fn defenders_rotate_on_audible_gunfire_without_seeing_the_carrier() {
    let opening = |x, shoot| {
        let mut world = World::with_defaults(11);
        assert!(world.set_slot(0, 0, 1, 1));
        for slot in 3..6 {
            assert!(world.set_slot(slot, 1, 2, 1));
        }
        assert!(world.command(0, 2, 0));
        world.tick();
        assert_eq!(world.round.phase, Phase::Live);
        world.players[0].as_mut().unwrap().position = Vec3::new(x, 0.0, 8.0);
        assert!(world.push_local_input(
            0,
            InputCmd {
                seq: 1,
                view_tick: world.tick_count,
                buttons: if shoot { FIRE } else { 0 },
                ..InputCmd::default()
            }
        ));
        for _ in 0..HZ / 2 {
            world.tick();
            let eye = world.players[0]
                .as_ref()
                .unwrap()
                .eye(&world.params.movement);
            for p in world.players[3..6].iter().flatten() {
                assert!(!world.los(eye, p.eye(&world.params.movement)));
                assert_eq!(p.loadout.shot_counter, 0);
            }
        }
        assert_eq!(
            world.players[0].as_ref().unwrap().loadout.shot_counter,
            u16::from(shoot)
        );
        world.players[3..6]
            .iter()
            .flatten()
            .map(|p| (p.position, p.yaw))
            .collect::<Vec<_>>()
    };
    let silent = opening(-20.0, false);
    assert_eq!(silent, opening(20.0, false));
    assert_ne!(silent, opening(-20.0, true));
    assert_ne!(opening(20.0, true), opening(-20.0, true));
}
