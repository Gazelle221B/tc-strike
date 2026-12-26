//! Paired 3v3 simulations. Run the same seeds with operations off and on.
//! BALANCE_FIRST=201 BALANCE_MATCHES=200 cargo test --release -p cs-core --test balance -- --ignored --nocapture

use cs_core::{
    bot::{think, BotMemory},
    math::{Vec3, HZ},
    player::{BACK, CROUCH, FORWARD, LEFT, RIGHT, USE},
    round::{BombState, Phase, Reason, Team},
    wire::EventKind,
    world::World,
};

fn retake() -> World {
    let mut world = World::with_defaults(7);
    for i in 0..3 {
        assert!(world.set_slot(i, 0, 1, 1));
    }
    assert!(world.set_slot(3, 1, 2, 1));
    world.round.number = 2;
    world.round.phase = Phase::BombPlanted;
    world.round.ticks_left = 30 * HZ as u16;
    world.round.bomb.state = BombState::Planted;
    world.round.bomb.position = Vec3::new(17.5, 0.0, -11.0);
    world
}

#[test]
fn exposed_defuser_reacts_before_aborting_and_can_stick_a_close_finish() {
    let mut world = retake();
    let mut memory = BotMemory::default();
    let def = world.players[3].as_mut().unwrap();
    def.position = world.round.bomb.position;
    def.yaw = 32768;
    world.round.bomb.defuser = Some(3);
    world.round.bomb.defuse_progress = HZ as u16;
    world.players[0].as_mut().unwrap().position = Vec3::new(17.5, 0.0, -6.0);
    world.tick_count = u32::from(world.params.bots.perception_ticks) - 3;
    assert!(think(&world, 3, &mut memory).down(USE));
    world.tick_count += HZ;
    assert!(!think(&world, 3, &mut memory).down(USE));
    world.round.bomb.defuse_progress = 6 * HZ as u16 - 12;
    assert!(think(&world, 3, &mut memory).down(USE));
    world.round.bomb.defuse_progress = HZ as u16;
    world.round.ticks_left = 6 * HZ as u16;
    assert!(think(&world, 3, &mut memory).down(USE));
}

#[test]
fn lone_defender_only_saves_a_rifle_that_matters_next_round() {
    let mut world = retake();
    let def = world.players[3].as_mut().unwrap();
    def.position = world.map.waypoint("def_spawn").unwrap().position();
    def.loadout.equip_primary(&world.params.weapons[3]);
    def.money = 0;
    let covering_exit = |w: &World| think(w, 3, &mut BotMemory::default()).down(CROUCH);
    assert!(covering_exit(&world));
    world.round.number = world.params.round.side_swap_after;
    assert!(!covering_exit(&world), "halftime resets weapons");
    world.round.number = 2;
    world.round.scores[0] = world.params.round.wins_required - 1;
    assert!(!covering_exit(&world), "match point");
    world.round.scores[0] = 0;
    world.players[3].as_mut().unwrap().money = 5000;
    assert!(!covering_exit(&world), "can already afford a full buy");
    world.players[3].as_mut().unwrap().money = 0;
    world.players[1].as_mut().unwrap().hp = 0;
    assert!(!covering_exit(&world), "healthy 1v2");
}

#[derive(Default, Debug)]
struct Stats {
    rounds: u32,
    atk: u32,
    plants: [u32; 2],
    defuses: u32,
    explosions: u32,
    timeouts: u32,
    kills: u32,
    reveals: u32,
    disarms: u32,
    attempts: u32,
    post_kills: u32,
    live: u32,
    post: u32,
    blocked: u32,
}

fn play(seed: u32, enabled: bool, detail: bool) -> ([u8; 2], Stats) {
    let mut world = World::with_defaults(seed);
    assert!(world.set_operations(enabled));
    for slot in 0..6 {
        assert!(world.set_slot(slot, slot / 3, 2, 1));
    }
    let mut s = Stats::default();
    let mut stuck = [0; 6];
    while world.round.phase != Phase::MatchEnd {
        assert!(world.tick_count < 13 * 152 * HZ, "seed {seed}");
        let phase = world.round.phase;
        world.tick();
        let planted = phase == Phase::BombPlanted;
        for event in world.drain_events() {
            match event.kind {
                EventKind::Planted => s.plants[usize::from(event.pos_cm[0] < 0)] += 1,
                EventKind::Kill => {
                    s.kills += 1;
                    s.post_kills += u32::from(planted);
                }
                EventKind::DefuseStart => s.attempts += 1,
                EventKind::Reveal => s.reveals += 1,
                EventKind::Disarm => s.disarms += 1,
                _ => (),
            }
        }
        if !matches!(phase, Phase::Live | Phase::BombPlanted) {
            stuck.fill(0);
            continue;
        }
        s.live += 1;
        s.post += u32::from(planted);
        for (n, p) in stuck.iter_mut().zip(world.players.iter().flatten()) {
            if p.alive()
                && p.prev_buttons & (FORWARD | BACK | LEFT | RIGHT) != 0
                && p.velocity.horizontal().length() < 0.05
            {
                *n += 1;
                s.blocked = s.blocked.max(*n);
            } else {
                *n = 0;
            }
        }
        if world.round.phase == Phase::RoundEnd {
            let (team, reason) = world.round.outcome.unwrap();
            if detail {
                let survivors = world
                    .players
                    .iter()
                    .flatten()
                    .filter(|p| p.alive() && p.team == Team::Def)
                    .count();
                println!("ops={enabled} seed={seed} round={} tick={} {team:?} {reason:?} defenders_alive={survivors}", world.round.number, world.tick_count);
            }
            s.rounds += 1;
            s.atk += u32::from(team == Team::Atk);
            s.defuses += u32::from(reason == Reason::Defuse);
            s.explosions += u32::from(reason == Reason::Explosion);
            s.timeouts += u32::from(reason == Reason::Time);
        }
    }
    assert_eq!(world.round.scores.into_iter().max(), Some(7));
    (world.round.scores, s)
}

#[test]
#[ignore = "paired balance benchmark"]
fn balance() {
    let env = |name, default| std::env::var(name).map_or(default, |s| s.parse::<u32>().unwrap());
    let first = env("BALANCE_FIRST", 1);
    let count = env("BALANCE_MATCHES", 200);
    assert!(count > 0);
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(12)) as u32;
    for enabled in [false, true] {
        let mut results = std::thread::scope(|scope| {
            (0..workers)
                .map(|i| {
                    scope.spawn(move || {
                        (first + i..first + count)
                            .step_by(workers as usize)
                            .map(|seed| (seed, play(seed, enabled, count == 1)))
                            .collect::<Vec<_>>()
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .flat_map(|t| t.join().unwrap())
                .collect::<Vec<_>>()
        });
        results.sort_by_key(|r| r.0);
        for (seed, (score, s)) in &results {
            if count == 1
                || s.explosions > 0
                || s.timeouts > 0
                || s.blocked >= HZ
                || s.rounds == 13 && s.disarms > 0
            {
                println!("ops={enabled} seed={seed} score={score:?} {s:?}");
            }
        }
        let sum = |f: fn(&Stats) -> u32| results.iter().map(|(_, (_, s))| f(s)).sum::<u32>();
        let rounds = sum(|s| s.rounds);
        let atk = sum(|s| s.atk);
        let plants = [sum(|s| s.plants[0]), sum(|s| s.plants[1])];
        let blocked = results.iter().map(|(_, (_, s))| s.blocked).max().unwrap();
        let total_plants = plants.iter().sum::<u32>();
        println!(
            "ops={enabled} seeds={first}..={} rounds={rounds} atk={atk} ({:.2}%) def={} \
             plants={plants:?} defuses={} booms={} timeouts={} kills={} reveals={} disarms={} \
             attempts={} post_kills={} avg_live={:.2}s avg_post={:.2}s blocked={blocked}",
            first + count - 1,
            100.0 * atk as f64 / rounds as f64,
            rounds - atk,
            sum(|s| s.defuses),
            sum(|s| s.explosions),
            sum(|s| s.timeouts),
            sum(|s| s.kills),
            sum(|s| s.reveals),
            sum(|s| s.disarms),
            sum(|s| s.attempts),
            sum(|s| s.post_kills),
            sum(|s| s.live) as f64 / HZ as f64 / rounds as f64,
            sum(|s| s.post) as f64 / HZ as f64 / total_plants.max(1) as f64,
        );
        assert!(blocked < HZ);
    }
}
