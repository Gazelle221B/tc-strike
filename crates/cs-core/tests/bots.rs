//! Bot behavior over whole rounds: finishing objectives wherever the rules let a
//! bomb lie, and keeping teammates apart, since nothing but behavior does.
//! SPACING_FIRST=1 SPACING_MATCHES=1000 cargo test --release -p cs-core --test bots spacing_benchmark -- --ignored --nocapture

use cs_core::{
    map::Map,
    math::{hash32, Pcg32, Vec3, HZ},
    params::DEFAULT_JSON,
    player::{InputCmd, PlayerState, FORWARD, JUMP, USE},
    round::{BombState, Phase, Reason, Team},
    wire::EventKind,
    world::World,
};

fn player(world: &World, slot: usize) -> &PlayerState {
    world.players[slot].as_ref().unwrap()
}

fn top(id: &str) -> [Vec3; 2] {
    let map = Map::default();
    let bounds = map.solids.iter().find(|s| s.id == id).unwrap().bounds;
    [bounds.min, bounds.max]
}

/// Every kind of place a hull can rest on a crate, overhanging edges included.
fn rests(id: &str) -> Vec<Vec3> {
    let [min, max] = top(id);
    let world = World::with_defaults(1);
    let m = &world.params.movement;
    let steps = |lo: f32, hi: f32| (0..=4).map(move |i| lo + (hi - lo) * i as f32 / 4.0);
    steps(min.x - 0.28, max.x + 0.28)
        .flat_map(|x| steps(min.z - 0.28, max.z + 0.28).map(move |z| Vec3::new(x, max.y, z)))
        .filter(|&p| world.map.can_occupy(p, m.half_width, m.height))
        .collect()
}

/// A human climbs A_LOW and plants there under the normal rules. Only the map's
/// spawns differ from the shipped game.
#[test]
fn defenders_defuse_a_bomb_planted_on_the_low_crate() {
    let mut map = Map::default();
    map.spawns.atk[0] = [23.0, -15.4];
    for (i, spawn) in map.spawns.def.iter_mut().enumerate() {
        *spawn = [-22.0 + i as f32, 20.0];
    }
    let map = serde_json::to_string(&map).unwrap();
    for seed in 1..=12 {
        let mut world = World::new(DEFAULT_JSON, &map, seed).unwrap();
        assert!(world.set_operations(seed % 2 == 0));
        assert!(world.set_slot(0, 0, 1, 1));
        for slot in 3..6 {
            assert!(world.set_slot(slot, 1, 2, 1));
        }
        assert!(world.command(0, 2, 0));
        let mut events = Vec::new();
        while world.round.phase != Phase::RoundEnd {
            assert!(world.tick_count < 150 * HZ, "seed {seed}");
            let p = player(&world, 0);
            let buttons = if world.round.phase != Phase::Live {
                0
            } else if p.position.y == 1.0 && p.grounded && p.position.z < -16.5 {
                USE
            } else if world.tick_count.is_multiple_of(2) {
                FORWARD | JUMP
            } else {
                FORWARD
            };
            if p.alive() {
                let cmd = InputCmd {
                    seq: world.tick_count + 1,
                    view_tick: world.tick_count,
                    buttons,
                    ..InputCmd::default()
                };
                assert!(world.push_local_input(0, cmd));
            }
            world.tick();
            events.extend(world.drain_events().map(|e| e.kind));
        }
        let bomb = world.round.bomb.position;
        assert!(bomb.y == 1.0 && bomb.z < -16.5, "seed {seed}: {bomb:?}");
        assert!(events.contains(&EventKind::Planted), "seed {seed}");
        assert_eq!(
            world.round.outcome,
            Some((Team::Def, Reason::Defuse)),
            "seed {seed}: bomb at {:?}",
            bomb
        );
    }
}

#[test]
fn a_lone_defender_reaches_every_plant_on_the_low_crate() {
    let rests = rests("A_LOW");
    assert!(rests.len() == 25);
    for bomb in rests {
        for from in ["def_spawn", "a_site", "a_gate_n", "a_back", "b_site"] {
            let mut world = World::with_defaults(7);
            assert!(world.set_slot(0, 0, 1, 1));
            assert!(world.set_slot(3, 1, 2, 1));
            world.round.phase = Phase::BombPlanted;
            world.round.ticks_left = 40 * HZ as u16;
            world.round.bomb.state = BombState::Planted;
            world.round.bomb.position = bomb;
            world.players[0].as_mut().unwrap().hp = 0;
            let start = world.map.waypoint(from).unwrap().position();
            world.players[3].as_mut().unwrap().position = start;
            while world.round.phase == Phase::BombPlanted {
                world.tick();
            }
            assert_eq!(
                world.round.outcome,
                Some((Team::Def, Reason::Defuse)),
                "bomb at {bomb:?} from {from}"
            );
        }
    }
}

/// A carrier shot on or against a crate leaves the bomb there.
#[test]
fn attackers_recover_a_bomb_from_any_low_crate_and_plant_it() {
    // A round whose plan is the A site, away from the enemy waiting at B.
    let seed = (1..)
        .find(|&seed| Pcg32::new(hash32(seed, 1, 1)).next_u32() & 1 == 0)
        .unwrap();
    for id in ["A_LOW", "LONG_LOW", "MID_LOW"] {
        let [min, max] = top(id);
        for mut bomb in rests(id) {
            // The bomb falls past an edge its carrier was leaning over.
            if !(min.x..=max.x).contains(&bomb.x) || !(min.z..=max.z).contains(&bomb.z) {
                bomb.y = 0.0;
            }
            let mut world = World::with_defaults(seed);
            assert!(world.set_slot(0, 0, 2, 1));
            assert!(world.set_slot(3, 1, 1, 1));
            world.round.phase = Phase::Live;
            world.round.ticks_left = 100 * HZ as u16;
            world.round.bomb.state = BombState::Dropped;
            world.round.bomb.position = bomb;
            // Behind the B site crates, out of sight of every route used here.
            world.players[3].as_mut().unwrap().position = Vec3::new(-25.5, 0.0, -12.0);
            let mut picked = None;
            while world.round.phase == Phase::Live {
                world.tick();
                if world.round.bomb.carrier == Some(0) {
                    picked.get_or_insert(world.tick_count);
                }
            }
            assert!(
                picked.is_some_and(|tick| tick < 30 * HZ),
                "{id} {bomb:?}: {picked:?}"
            );
            assert_eq!(world.round.phase, Phase::BombPlanted, "{id} {bomb:?}");
        }
    }
}

#[test]
fn a_bomb_on_open_ground_is_walked_onto_directly() {
    for state in [BombState::Planted, BombState::Dropped] {
        let slot = if state == BombState::Planted { 3 } else { 0 };
        let mut world = World::with_defaults(7);
        assert!(world.set_slot(slot, slot / 3, 2, 1));
        // A hidden opponent keeps the round open.
        assert!(world.set_slot(3 - slot, 1 - slot / 3, 1, 1));
        let hidden = world.players[usize::from(3 - slot)].as_mut().unwrap();
        hidden.position = Vec3::new(-25.5, 0.0, -12.0);
        world.round.phase = if slot == 3 {
            Phase::BombPlanted
        } else {
            Phase::Live
        };
        world.round.ticks_left = 40 * HZ as u16;
        world.round.bomb.state = state;
        world.round.bomb.position = Vec3::new(17.5, 0.0, -11.0);
        let p = world.players[usize::from(slot)].as_mut().unwrap();
        p.position = Vec3::new(17.5, 0.0, -18.0);
        p.yaw = 32768;
        let reached = (0..2 * HZ).any(|_| {
            world.tick();
            let p = player(&world, usize::from(slot));
            assert!(p.position.y == 0.0 && (p.position.x - 17.5).abs() < 0.05);
            world.round.bomb.carrier.or(world.round.bomb.defuser) == Some(slot)
        });
        assert!(reached, "{state:?}");
    }
}

/// Closer than this, two models read as one.
const STACKED: f32 = 0.2;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Stack {
    ticks: u32,
    seed: u32,
    round: u8,
    planted: bool,
    pair: [usize; 2],
    team: Option<Team>,
    position: [f32; 2],
}

#[derive(Debug, Default, PartialEq)]
struct Spacing {
    live: u32,
    /// Ticks with any stacked pair, and with any pair of touching hulls.
    stacked: u32,
    touching: u32,
    /// The longest uninterrupted stack of one pair in each round.
    rounds: Vec<Stack>,
    score: [u8; 2],
    hash: u32,
}

impl Spacing {
    fn worst(&self) -> Stack {
        self.rounds
            .iter()
            .copied()
            .max_by_key(|s| s.ticks)
            .expect("a match has rounds")
    }
}

fn spacing(seed: u32, operations: bool) -> Spacing {
    let mut world = World::with_defaults(seed);
    assert!(world.set_operations(operations));
    for slot in 0..6 {
        assert!(world.set_slot(slot, slot / 3, 2, 1));
    }
    let mut result = Spacing::default();
    let pairs: Vec<_> = (0..6)
        .flat_map(|a| (a + 1..6).map(move |b| [a, b]))
        .collect();
    let mut runs = vec![0; pairs.len()];
    while world.round.phase != Phase::MatchEnd {
        assert!(world.tick_count < 13 * 152 * HZ, "seed {seed}");
        let phase = world.round.phase;
        world.tick();
        if !matches!(phase, Phase::Live | Phase::BombPlanted) {
            runs.fill(0);
            continue;
        }
        let round = usize::from(world.round.number);
        result.rounds.resize(round, Stack::default());
        result.live += 1;
        let (mut stacked, mut touching) = (false, false);
        let worst = &mut result.rounds[round - 1];
        for (run, &pair) in runs.iter_mut().zip(&pairs) {
            let [p, q] = pair.map(|i| world.players[i].as_ref().unwrap());
            let gap = (p.position - q.position).length();
            let mates = p.team == q.team && p.alive() && q.alive();
            touching |= mates && gap < 2.0 * world.params.movement.half_width;
            if !mates || gap >= STACKED {
                *run = 0;
                continue;
            }
            stacked = true;
            *run += 1;
            if *run > worst.ticks {
                *worst = Stack {
                    ticks: *run,
                    seed,
                    round: world.round.number,
                    planted: phase == Phase::BombPlanted,
                    pair,
                    team: Some(p.team),
                    position: [p.position.x, p.position.z],
                };
            }
        }
        result.stacked += u32::from(stacked);
        result.touching += u32::from(touching);
    }
    result.score = world.round.scores;
    result.hash = world.state_hash();
    assert_eq!(result.score.into_iter().max(), Some(7), "seed {seed}");
    result
}

#[test]
#[ignore = "bot spacing benchmark"]
fn spacing_benchmark() {
    let env = |name, default| std::env::var(name).map_or(default, |s| s.parse::<u32>().unwrap());
    let first = env("SPACING_FIRST", 1);
    let count = env("SPACING_MATCHES", 200);
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(12)) as u32;
    for operations in [false, true] {
        let mut matches = std::thread::scope(|scope| {
            (0..workers)
                .map(|i| {
                    scope.spawn(move || {
                        (first + i..first + count)
                            .step_by(workers as usize)
                            .map(|seed| spacing(seed, operations))
                            .collect::<Vec<_>>()
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .flat_map(|t| t.join().unwrap())
                .collect::<Vec<_>>()
        });
        matches.sort_by_key(|m| m.worst().seed);
        let sum = |f: fn(&Spacing) -> u32| matches.iter().map(f).sum::<u32>();
        let mut rounds: Vec<_> = matches.iter().flat_map(|m| &m.rounds).collect();
        rounds.sort_by_key(|s| std::cmp::Reverse(s.ticks));
        for stack in rounds.iter().take(8) {
            println!("ops={operations} {stack:?}");
        }
        let over = |ticks| rounds.iter().filter(|s| s.ticks >= ticks).count();
        println!(
            "ops={operations} seeds={first}..={} rounds={} stacked={:.3}% touching={:.2}% \
             longest={} rounds_over_half_sec={} rounds_over_1s={} rounds_over_2s={}",
            first + count - 1,
            rounds.len(),
            100.0 * f64::from(sum(|m| m.stacked)) / f64::from(sum(|m| m.live)),
            100.0 * f64::from(sum(|m| m.touching)) / f64::from(sum(|m| m.live)),
            rounds[0].ticks,
            over(HZ / 2),
            over(HZ),
            over(2 * HZ),
        );
    }
}

/// Seeds that used to walk, hold and fight stacked for up to 16 seconds.
#[test]
fn teammates_do_not_stay_stacked() {
    for (seed, operations) in [(759, true), (2, true), (472, true), (118, false)] {
        let m = spacing(seed, operations);
        let worst = m.worst();
        assert!(worst.ticks < 2 * HZ, "{worst:?}");
        assert!(
            m.stacked * 100 < m.live,
            "seed {seed}: {}/{}",
            m.stacked,
            m.live
        );
        assert_eq!(m, spacing(seed, operations), "seed {seed}");
    }
}

/// Bots give way to people, who have no reason to move, and settle beside them.
#[test]
fn a_bot_settles_beside_a_person_holding_its_post() {
    // The bot's own post after a plant is the back entrance of either site.
    for (x, back) in [(17.5, "a_back"), (-22.0, "b_back")] {
        let mut world = World::with_defaults(7);
        assert!(world.set_slot(0, 0, 1, 1));
        assert!(world.set_slot(1, 0, 2, 1));
        assert!(world.set_slot(2, 0, 1, 1));
        assert!(world.set_slot(3, 1, 1, 1));
        world.round.phase = Phase::BombPlanted;
        world.round.ticks_left = 30 * HZ as u16;
        world.round.bomb.state = BombState::Planted;
        world.round.bomb.position = Vec3::new(x, 0.0, -9.0);
        let post = world.map.waypoint(back).unwrap().position();
        // The bot outranks slot 2 but never a person.
        for (slot, position) in [
            (0, Vec3::new(0.0, 0.0, 21.0)),
            (1, Vec3::new(x, 0.0, -12.0)),
            (2, post),
            (3, Vec3::new(0.0, 0.0, -10.0)),
        ] {
            world.players[slot].as_mut().unwrap().position = position;
        }
        for _ in 0..5 * HZ {
            world.tick();
        }
        assert_eq!(world.round.phase, Phase::BombPlanted);
        let settled = world.players[1].as_ref().unwrap().position;
        let gap = (settled - post).length();
        assert!((STACKED..1.2).contains(&gap), "{back}: {gap}");
        for _ in 0..3 * HZ {
            world.tick();
            let p = world.players[1].as_ref().unwrap();
            assert!((p.position - settled).length() < 0.1, "{back}");
        }
    }
}

/// Finds seeds for the exhibition match: 6-6, then a lone defender outlasts the
/// remaining attackers after the plant and defuses. Slots 0..3 defend by then.
/// SHOWCASE_MATCHES=3000 cargo test --release -p cs-core --test bots showcase -- --ignored --nocapture
#[test]
#[ignore = "exhibition seed search"]
fn showcase() {
    let count = std::env::var("SHOWCASE_MATCHES").map_or(1000, |n| n.parse::<u32>().unwrap());
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(12)) as u32;
    let mut found = std::thread::scope(|scope| {
        (0..workers)
            .map(|i| {
                scope.spawn(move || {
                    (1 + i..=count)
                        .step_by(workers as usize)
                        .filter_map(clutch)
                        .collect::<Vec<_>>()
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .flat_map(|t| t.join().unwrap())
            .collect::<Vec<_>>()
    });
    // Least time left on the bomb first.
    found.sort();
    for (left, seed, story) in &found {
        println!(
            "seed={seed} left={:.1}s {story}",
            f64::from(*left) / HZ as f64
        );
    }
    println!("{} of {count} seeds", found.len());
}

fn clutch(seed: u32) -> Option<(u16, u32, String)> {
    let mut world = World::with_defaults(seed);
    assert!(world.set_operations(true));
    for slot in 0..6 {
        assert!(world.set_slot(slot, slot / 3, 2, 1));
    }
    let mut rounds = String::new();
    let mut finale = String::new();
    let (mut start, mut left, mut outnumbered) = (0, 0, 0);
    while world.round.phase != Phase::MatchEnd {
        let phase = world.round.phase;
        if world.round.ticks_left > 0 && phase == Phase::BombPlanted {
            left = world.round.ticks_left;
        }
        world.tick();
        if phase == Phase::Buy && world.round.phase == Phase::Live {
            start = world.tick_count;
        }
        let events: Vec<_> = world.drain_events().collect();
        if world.round.number == 13 {
            let alive = |team| {
                let players = world.players.iter().flatten();
                players.filter(|p| p.alive() && p.team == team).count()
            };
            let [atk, def] = [alive(Team::Atk), alive(Team::Def)];
            if world.round.phase == Phase::BombPlanted && def == 1 {
                outnumbered = outnumbered.max(atk);
            }
            for e in events {
                if matches!(
                    e.kind,
                    EventKind::Kill | EventKind::Planted | EventKind::DefuseStart
                ) {
                    let at = f64::from(world.tick_count - start) / HZ as f64;
                    finale += &format!(" {at:.1}s {:?} by {} ({atk}v{def})", e.kind, e.slot_a);
                }
            }
        }
        if phase != Phase::RoundEnd && world.round.phase == Phase::RoundEnd {
            let (team, reason) = world.round.outcome.unwrap();
            rounds += &format!(" {team:?}-{reason:?}");
        }
    }
    (world.round.number == 13 && outnumbered >= 2 && rounds.ends_with("Def-Defuse")).then(|| {
        let story = format!(
            "{outnumbered}v1 ticks={}{rounds} |{finale}",
            world.tick_count
        );
        (left, seed, story)
    })
}
