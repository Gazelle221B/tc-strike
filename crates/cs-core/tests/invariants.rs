use cs_core::{
    combat::{self, HitPart, Pose},
    map::{Aabb, Solid},
    math::{asinf, atan2f, quantize_pitch, quantize_yaw, Vec3},
    player::{InputCmd, PlayerState, CROUCH, FIRE, FORWARD, JUMP, RELOAD, SCOPE, USE, WALK},
    round::{BombState, Phase, Reason, Team},
    weapon::{Ammo, ShotIntent},
    wire::{Event, EventKind, Snapshot},
    world::World,
};

fn setup() -> World {
    let mut world = World::with_defaults(7);
    assert!(world.set_slot(0, 0, 1, 0));
    assert!(world.set_slot(1, 1, 1, 1));
    world.map.solids.clear();
    world
}

fn player(world: &World, slot: usize) -> &PlayerState {
    world.players[slot].as_ref().unwrap()
}

fn live(world: &mut World) {
    world.round.ticks_left = 1;
    world.tick();
    assert_eq!(world.round.phase, Phase::Live);
}

fn cmd(world: &mut World, slot: u8, buttons: u16, weapon_sel: u8) {
    let p = player(world, usize::from(slot));
    let cmd = InputCmd {
        seq: world.tick_count + 1,
        buttons,
        yaw: p.yaw,
        pitch: p.pitch,
        weapon_sel,
        view_tick: world.tick_count + 1,
    };
    assert!(world.push_local_input(slot, cmd));
}

fn step(world: &mut World, slot: u8, buttons: u16) {
    cmd(world, slot, buttons, 0);
    world.tick();
}

fn equip(world: &mut World, slot: usize, id: usize) {
    world.players[slot]
        .as_mut()
        .unwrap()
        .loadout
        .equip_primary(&world.params.weapons[id]);
}

fn events(world: &mut World) -> Vec<Event> {
    world.drain_events().collect()
}

fn aim(world: &mut World, slot: usize, target: Vec3) {
    let p = world.players[slot].as_mut().unwrap();
    let delta = target - p.eye(&world.params.movement);
    p.yaw = quantize_yaw(atan2f(-delta.x, -delta.z));
    p.pitch = quantize_pitch(asinf(delta.y / delta.length()));
}

#[test]
fn i01_magazine_only_decrements_on_a_shot_and_empty_magazine_dry_fires() {
    let mut world = setup();
    live(&mut world);
    world.players[0].as_mut().unwrap().loadout.pistol_ammo = Ammo { mag: 1, reserve: 0 };
    step(&mut world, 0, FIRE);
    assert_eq!(player(&world, 0).loadout.pistol_ammo.mag, 0);
    assert_eq!(
        events(&mut world)
            .iter()
            .filter(|e| e.kind == EventKind::Shot)
            .count(),
        1
    );
    step(&mut world, 0, 0);
    for _ in 0..world.params.weapons[1].fire_interval_ticks {
        world.tick();
    }
    step(&mut world, 0, FIRE);
    assert_eq!(player(&world, 0).loadout.pistol_ammo.mag, 0);
    let kinds: Vec<_> = events(&mut world).into_iter().map(|e| e.kind).collect();
    assert_eq!(kinds, [EventKind::DryFire]);
}

#[test]
fn i02_fire_intervals_and_semiautomatic_rising_edge() {
    let mut world = setup();
    world.players[1].as_mut().unwrap().position.x = 6.0;
    live(&mut world);
    for _ in 0..40 {
        step(&mut world, 0, FIRE);
    }
    assert_eq!(
        events(&mut world)
            .iter()
            .filter(|e| e.kind == EventKind::Shot)
            .count(),
        1
    );
    step(&mut world, 0, 0);
    step(&mut world, 0, FIRE);
    assert_eq!(
        events(&mut world)
            .iter()
            .filter(|e| e.kind == EventKind::Shot)
            .count(),
        1
    );

    equip(&mut world, 0, 3);
    for _ in 0..60 {
        step(&mut world, 0, FIRE);
    }
    let shot_ticks: Vec<_> = events(&mut world)
        .into_iter()
        .filter(|e| e.kind == EventKind::Shot)
        .map(|e| e.tick_lo)
        .collect();
    assert!(shot_ticks.len() > 2);
    assert!(shot_ticks
        .windows(2)
        .all(|pair| pair[1] - pair[0] == u16::from(world.params.weapons[3].fire_interval_ticks)));
}

#[test]
fn i03_dead_player_input_and_commands_have_no_effect() {
    let mut world = setup();
    assert!(world.set_slot(2, 0, 1, 0));
    world.players[0].as_mut().unwrap().hp = 0;
    let initial = world.state_hash();
    for (kind, arg) in [(1, 10), (2, 0), (3, 0)] {
        assert!(!world.command(0, kind, arg));
    }
    let input = InputCmd {
        seq: 1,
        buttons: FIRE | USE | JUMP | FORWARD,
        weapon_sel: 3,
        ..InputCmd::default()
    };
    assert!(!world.push_local_input(0, input));
    assert_eq!(world.state_hash(), initial);
    live(&mut world);
    let before = player(&world, 0).clone();
    assert!(!world.push_local_input(0, input));
    world.tick();
    let after = player(&world, 0);
    assert_eq!(
        (
            after.position,
            after.hp,
            after.money,
            after.loadout.active,
            after.loadout.shot_counter
        ),
        (
            before.position,
            0,
            before.money,
            before.loadout.active,
            before.loadout.shot_counter
        )
    );
    assert_eq!(world.round.bomb.carrier, Some(2));
}

#[test]
fn i04_reload_conserves_ammo_and_switch_cancels_on_completion_tick() {
    let mut world = setup();
    live(&mut world);
    equip(&mut world, 0, 2);
    let original = Ammo {
        mag: 6,
        reserve: 12,
    };
    world.players[0].as_mut().unwrap().loadout.primary_ammo = original;
    let reload = world.params.ticks().reload[2];
    step(&mut world, 0, RELOAD);
    for _ in 1..reload {
        step(&mut world, 0, FIRE);
        assert_eq!(player(&world, 0).loadout.primary_ammo, original);
    }
    assert_eq!(player(&world, 0).loadout.reload_left, 1);
    cmd(&mut world, 0, FIRE, 2);
    world.tick();
    let loadout = &player(&world, 0).loadout;
    assert_eq!(loadout.active, 1);
    assert_eq!(loadout.primary_ammo, original);
    assert_eq!(loadout.reload_left, 0);
    assert_eq!(loadout.switch_left, 16);
    assert!(!events(&mut world).iter().any(|e| e.kind == EventKind::Shot));

    equip(&mut world, 0, 2);
    world.players[0].as_mut().unwrap().loadout.primary_ammo = original;
    step(&mut world, 0, RELOAD);
    for _ in 0..reload {
        world.tick();
    }
    let loadout = &player(&world, 0).loadout;
    assert_eq!(loadout.reload_left, 0);
    assert_eq!(
        loadout.primary_ammo,
        Ammo {
            mag: 18,
            reserve: 0
        }
    );
}

#[test]
fn longbow_unscopes_on_shot_and_rescopes_when_bolt_cycle_finishes() {
    let mut world = setup();
    live(&mut world);
    equip(&mut world, 0, 4);
    step(&mut world, 0, SCOPE);
    assert!(player(&world, 0).loadout.scoped);
    assert_eq!(player(&world, 0).loadout.max_speed(&world.params), 1.90);
    step(&mut world, 0, FIRE);
    let interval = world.params.weapons[4].fire_interval_ticks;
    for _ in 1..interval {
        assert!(!player(&world, 0).loadout.scoped);
        step(&mut world, 0, FIRE);
    }
    assert!(!player(&world, 0).loadout.scoped);
    step(&mut world, 0, FIRE);
    assert!(player(&world, 0).loadout.scoped);
    assert_eq!(player(&world, 0).loadout.shot_counter, 1);
}

#[test]
fn i05_opponents_can_trade_kills_and_health_armor_are_bounded() {
    let mut world = setup();
    live(&mut world);
    for (slot, z) in [(0, 1.0), (1, -1.0)] {
        equip(&mut world, slot, 4);
        let p = world.players[slot].as_mut().unwrap();
        p.position = Vec3::new(0.0, 0.0, z);
        p.armor = 100;
        aim(&mut world, slot, Vec3::new(0.0, 1.0, -z));
        cmd(&mut world, slot as u8, FIRE, 0);
    }
    world.tick();
    assert_eq!(world.round.outcome, Some((Team::Def, Reason::Elimination)));
    for slot in [0, 1] {
        let p = player(&world, slot);
        assert!(!p.alive());
        assert_eq!((p.hp, p.armor, p.kills, p.deaths), (0, 0, 1, 1));
    }
    assert_eq!(
        events(&mut world)
            .iter()
            .filter(|e| e.kind == EventKind::Kill)
            .count(),
        2
    );
}

#[test]
fn i06_shots_pass_through_teammates_without_damage() {
    let mut world = setup();
    assert!(world.set_slot(2, 0, 1, 0));
    live(&mut world);
    for (slot, z) in [(0, 1.0), (1, -1.0), (2, 0.0)] {
        world.players[slot].as_mut().unwrap().position = Vec3::new(0.0, 0.0, z);
    }
    equip(&mut world, 0, 4);
    aim(&mut world, 0, Vec3::new(0.0, 1.0, -1.0));
    step(&mut world, 0, FIRE);
    assert_eq!(player(&world, 2).hp, 100);
    assert_eq!(player(&world, 1).hp, 0);
}

#[test]
fn i07_wall_occludes_and_head_sphere_wins_over_body_capsule() {
    let world = setup();
    let mut map = world.map;
    let weapon = &world.params.weapons[3];
    let target = (
        1,
        Team::Def,
        Pose {
            position: Vec3::ZERO,
            height: 1.8,
        },
    );
    let shot = ShotIntent {
        slot: 0,
        weapon: 3,
        origin: Vec3::new(0.0, 1.55, 4.0),
        direction: Vec3::new(0.0, 0.0, -1.0),
        view_tick: 0,
    };
    let trace =
        |map: &_, shot| combat::trace(map, shot, weapon, &world.params.combat, Team::Atk, [target]);
    assert_eq!(trace(&map, shot).hit.unwrap().part, HitPart::Head);
    let body_shot = ShotIntent {
        origin: Vec3::new(0.0, 0.8, 4.0),
        ..shot
    };
    assert_eq!(trace(&map, body_shot).hit.unwrap().part, HitPart::Body);
    let cap = combat::ray_capsule(
        Vec3::new(0.0, 3.0, 0.0),
        Vec3::new(0.0, -1.0, 0.0),
        Vec3::new(0.0, 0.26, 0.0),
        Vec3::new(0.0, 1.38, 0.0),
        0.26,
    )
    .unwrap();
    assert!((cap - 1.36).abs() < 1e-5);
    assert_eq!(combat::damage(weapon, HitPart::Head, 0.0, 100).hp, 105);
    assert_eq!(combat::damage(weapon, HitPart::Body, 0.0, 100).hp, 26);
    assert_eq!(combat::damage(weapon, HitPart::Body, 10.0, 0).hp, 32);
    map.solids.push(Solid {
        id: "wall".into(),
        bounds: Aabb {
            min: Vec3::new(-1.0, 0.0, 1.0),
            max: Vec3::new(1.0, 3.0, 2.0),
        },
    });
    let blocked = trace(&map, shot);
    assert_eq!(blocked.hit, None);
    assert_eq!(blocked.impact.z, 2.0);
}

#[test]
fn i11_buy_freezes_position_checks_funds_and_spends_once_in_arrival_order() {
    let mut world = setup();
    let initial = player(&world, 0).position;
    assert!(!world.command(0, 1, 2));
    assert!(world.command(0, 1, 10));
    assert!(!world.command(0, 1, 10));
    step(&mut world, 0, FORWARD | JUMP | FIRE);
    let p = player(&world, 0);
    assert_eq!(
        (p.position, p.money, p.armor, p.loadout.shot_counter),
        (initial, 150, 100, 0)
    );
    world.players[1].as_mut().unwrap().money = 3400;
    assert!(world.command(1, 3, 0));
    world.tick();
    let p = player(&world, 1);
    assert_eq!((p.money, p.armor, p.loadout.primary), (50, 100, Some(3)));
    live(&mut world);
    assert!(!world.command(0, 1, 10));
}

#[test]
fn i12_ready_and_timers_transition_only_through_allowed_phases() {
    let mut w = setup();
    assert!(w.command(0, 2, 0));
    w.tick();
    assert_eq!(w.round.phase, Phase::Buy);
    assert!(w.command(1, 2, 0));
    w.tick();
    assert_eq!(w.round.phase, Phase::Live);
    assert_eq!(w.round.ticks_left, 6400);
    w.round.ticks_left = 1;
    w.tick();
    assert_eq!(w.round.phase, Phase::RoundEnd);
    assert_eq!(w.round.outcome, Some((Team::Def, Reason::Time)));
    w.round.ticks_left = 1;
    w.tick();
    assert_eq!(w.round.phase, Phase::Buy);
    let changes: Vec<_> = events(&mut w)
        .into_iter()
        .filter(|e| e.kind == EventKind::PhaseChange)
        .map(|e| e.arg)
        .collect();
    assert_eq!(changes, [1, 3, 0]);
}

fn at_site() -> World {
    let mut world = setup();
    live(&mut world);
    world.players[0].as_mut().unwrap().position = Vec3::new(16.0, 0.0, -13.0);
    world
}

fn plant(world: &mut World) {
    for _ in 0..world.params.ticks().plant {
        step(world, 0, USE);
    }
    assert_eq!(world.round.phase, Phase::BombPlanted);
}

#[test]
fn i13_plant_requires_carrier_site_and_continuity_and_beats_live_timeout() {
    let mut world = at_site();
    let ticks = world.params.ticks().plant;
    step(&mut world, 1, USE);
    assert_eq!(world.round.bomb.plant_progress, 0);
    step(&mut world, 0, USE);
    assert_eq!(world.round.bomb.plant_progress, 1);
    step(&mut world, 0, 0);
    assert_eq!(world.round.bomb.plant_progress, 0);
    world.players[0].as_mut().unwrap().position.x = 14.0;
    step(&mut world, 0, USE);
    assert_eq!(world.round.bomb.plant_progress, 0);
    world.players[0].as_mut().unwrap().position.x = 16.0;
    world.round.ticks_left = ticks;
    for i in 1..ticks {
        step(&mut world, 0, USE);
        assert_eq!(world.round.bomb.plant_progress, i);
        assert_eq!(world.round.phase, Phase::Live);
    }
    step(&mut world, 0, USE);
    assert_eq!(
        (
            world.round.phase,
            world.round.bomb.state,
            world.round.ticks_left
        ),
        (
            Phase::BombPlanted,
            BombState::Planted,
            world.params.ticks().bomb
        )
    );
    assert_eq!(player(&world, 0).money, 1100);
}

#[test]
fn bomb_drops_on_carrier_death_and_a_nearby_attacker_picks_it_up() {
    let mut world = at_site();
    assert!(world.set_slot(2, 0, 1, 0));
    world.players[0].as_mut().unwrap().hp = 0;
    let carrier_position = player(&world, 0).position;
    world.tick();
    assert_eq!(world.round.bomb.state, BombState::Dropped);
    assert_eq!(world.round.bomb.position, carrier_position);
    world.players[2].as_mut().unwrap().position = carrier_position + Vec3::new(0.99, 0.0, 0.0);
    world.tick();
    assert_eq!(world.round.bomb.carrier, Some(2));
    let kinds: Vec<_> = events(&mut world).into_iter().map(|e| e.kind).collect();
    assert!(kinds.contains(&EventKind::BombDropped) && kinds.contains(&EventKind::BombPicked));
}

#[test]
fn i14_defuse_is_exclusive_resets_out_of_range_and_wins_at_expiry() {
    let mut world = at_site();
    assert!(world.set_slot(2, 1, 1, 0));
    plant(&mut world);
    let bomb = world.round.bomb.position;
    for slot in [1, 2] {
        world.players[slot].as_mut().unwrap().position = bomb + Vec3::new(0.0, 0.0, 1.0);
    }
    step(&mut world, 2, USE);
    cmd(&mut world, 1, USE, 0);
    cmd(&mut world, 2, USE, 0);
    world.tick();
    assert_eq!(
        (world.round.bomb.defuser, world.round.bomb.defuse_progress),
        (Some(2), 2)
    );
    world.players[2].as_mut().unwrap().position.z = bomb.z + 1.51;
    step(&mut world, 1, 0);
    assert_eq!(
        (world.round.bomb.defuser, world.round.bomb.defuse_progress),
        (None, 0)
    );
    let ticks = world.params.ticks().defuse;
    world.round.ticks_left = ticks;
    for i in 1..ticks {
        step(&mut world, 1, USE);
        assert_eq!(world.round.bomb.defuse_progress, i);
        assert_eq!(world.round.phase, Phase::BombPlanted);
    }
    step(&mut world, 1, USE);
    assert_eq!(world.round.outcome, Some((Team::Def, Reason::Defuse)));
    assert_eq!(world.round.bomb.state, BombState::Defused);
    assert_eq!(player(&world, 1).money, 1100);
    assert!(!events(&mut world)
        .iter()
        .any(|e| e.kind == EventKind::Exploded));
}

#[test]
fn i15_bomb_explodes_at_exact_tick_despite_atk_elimination() {
    let mut world = at_site();
    plant(&mut world);
    world.players[0].as_mut().unwrap().hp = 0;
    let ticks = world.params.ticks().bomb;
    for _ in 1..ticks {
        world.tick();
        assert_eq!(world.round.phase, Phase::BombPlanted);
    }
    world.tick();
    assert_eq!(world.round.outcome, Some((Team::Atk, Reason::Explosion)));
    assert_eq!(world.round.bomb.state, BombState::Exploded);
    assert!(events(&mut world)
        .iter()
        .any(|event| event.kind == EventKind::Exploded));
}

#[test]
fn i16_read_accessors_preserve_deterministic_simulation_state() {
    let mut a = setup();
    let mut b = setup();
    for tick in 0..680 {
        let buttons = if tick % 16 < 8 { FORWARD | FIRE } else { JUMP };
        step(&mut a, 0, buttons);
        step(&mut b, 0, buttons);
        let expected = b.state_hash();
        assert!(b.view(0, 0.5));
        assert!(Snapshot::decode_for_map(b.view_bytes(), &b.map).is_some());
        assert!(Snapshot::decode_for_map(&b.snapshot(0), &b.map).is_some());
        b.los(player(&b, 0).position, player(&b, 1).position);
        b.checkpoint();
        b.take_events();
        assert_eq!(b.state_hash(), expected, "read mutated tick {tick}");
        assert_eq!(
            a.state_hash(),
            expected,
            "simulation diverged at tick {tick}"
        );
    }
}

#[test]
fn i17_round_payout_is_once_loss_bonus_caps_and_side_swap_resets_economy() {
    let mut world = setup();
    let capped_losses = [1400, 1900, 2400, 2900, 2900, 2900];
    for (i, expected) in capped_losses.into_iter().enumerate() {
        let money = 3000;
        world.players[0].as_mut().unwrap().money = money;
        world.players[1].as_mut().unwrap().money = 8500;
        equip(&mut world, 0, 3);
        world.players[0].as_mut().unwrap().armor = 100;
        live(&mut world);
        world.round.ticks_left = 1;
        world.tick();
        assert_eq!(world.round.scores, [0, (i + 1) as u8]);
        assert_eq!(player(&world, 0).money, money);
        world.tick();
        assert_eq!(world.round.scores, [0, (i + 1) as u8]);
        world.round.ticks_left = 1;
        world.tick();
        assert_eq!(world.round.phase, Phase::Buy);
        if i < 5 {
            assert_eq!(player(&world, 0).money, money + expected);
            assert_eq!(player(&world, 0).loadout.primary, Some(3));
            assert_eq!(player(&world, 0).armor, 100);
            assert_eq!(player(&world, 1).money, 9000);
        }
    }
    assert_eq!(world.round.scores, [6, 0]);
    assert_eq!(world.round.number, 7);
    assert_eq!(world.round.loss_streaks, [0, 0]);
    assert_eq!(player(&world, 0).team, Team::Def);
    assert_eq!(player(&world, 1).team, Team::Atk);
    for slot in [0, 1] {
        let p = player(&world, slot);
        assert_eq!(
            (p.money, p.armor, p.loadout.primary, p.loadout.active),
            (800, 0, None, 1)
        );
    }
}

#[test]
fn i17_death_loses_gear_survivor_keeps_it_and_checkpoint_restarts_buy() {
    let mut world = setup();
    live(&mut world);
    for slot in [0, 1] {
        equip(&mut world, slot, 4);
        let p = world.players[slot].as_mut().unwrap();
        p.armor = 100;
        p.position = Vec3::new(0.0, 0.0, if slot == 0 { 1.0 } else { -1.0 });
    }
    aim(&mut world, 0, Vec3::new(0.0, 1.0, -1.0));
    step(&mut world, 0, FIRE);
    assert_eq!(
        (player(&world, 1).loadout.primary, player(&world, 1).armor),
        (None, 0)
    );
    world.round.ticks_left = 1;
    world.tick();
    assert_eq!(
        (player(&world, 1).loadout.primary, player(&world, 1).armor),
        (None, 0)
    );
    assert_eq!(
        (player(&world, 0).loadout.primary, player(&world, 0).armor),
        (Some(4), 100)
    );
    assert_eq!(player(&world, 0).loadout.primary_ammo.mag, 4);
    let checkpoint = world.checkpoint();
    live(&mut world);
    assert_eq!(world.checkpoint(), checkpoint);
    let mut other = World::with_defaults(0);
    assert!(other.resume(&checkpoint));
    assert_eq!(
        (
            other.seed,
            other.epoch,
            other.round.phase,
            other.round.scores
        ),
        (7, 1, Phase::Buy, [1, 0])
    );
    assert_eq!(player(&other, 0).loadout.primary, Some(4));
    assert_eq!(player(&other, 0).loadout.primary_ammo.mag, 4);
    assert_eq!(player(&other, 0).kills, 1);
    assert_eq!(player(&other, 1).deaths, 1);
}

#[test]
fn i18_seventh_win_ends_match_then_resets_to_buy() {
    let mut world = setup();
    for i in 0..7 {
        live(&mut world);
        if i == 6 {
            world.players[0].as_mut().unwrap().hp = 0;
        }
        world.round.ticks_left = 1;
        world.tick();
        assert_eq!(world.round.scores.iter().sum::<u8>(), i + 1);
        world.round.ticks_left = 1;
        world.tick();
    }
    assert_eq!(world.round.phase, Phase::MatchEnd);
    assert_eq!(world.round.scores, [7, 0]);
    world.round.ticks_left = 1;
    world.tick();
    assert_eq!(world.round.phase, Phase::Buy);
    assert_eq!(world.round.number, 1);
    assert_eq!(world.round.scores, [0, 0]);
    assert_eq!(player(&world, 0).money, 800);
}

#[test]
fn i19_steps_track_running_distance_and_walking_crouching_are_silent() {
    for button in [0, WALK, CROUCH] {
        let mut world = setup();
        live(&mut world);
        world.players[0].as_mut().unwrap().position = Vec3::ZERO;
        let speed = player(&world, 0).loadout.max_speed(&world.params);
        let mut qualifying_distance = 0.0;
        for _ in 0..230 {
            let before = player(&world, 0).position;
            step(&mut world, 0, FORWARD | button);
            let p = player(&world, 0);
            if button == 0
                && p.velocity.horizontal().length() > speed * world.params.noise.footstep_speed_frac
            {
                qualifying_distance += (p.position - before).horizontal().length();
            }
        }
        let count = events(&mut world)
            .into_iter()
            .filter(|e| e.kind == EventKind::Footstep)
            .count();
        assert_eq!(
            count,
            (qualifying_distance / world.params.noise.footstep_distance) as usize
        );
        assert_eq!(count > 3, button == 0);
    }
}

#[test]
fn i22_rewind_uses_past_pose_and_caps_to_thirteen_ticks() {
    let scenario = |rewind: u32, moved_before_window: bool| {
        let mut world = setup();
        live(&mut world);
        equip(&mut world, 0, 4);
        world.players[0].as_mut().unwrap().position = Vec3::new(0.0, 0.0, 1.0);
        world.players[1].as_mut().unwrap().position = Vec3::new(0.0, 0.0, -1.0);
        aim(&mut world, 0, Vec3::new(0.0, 1.0, -1.0));
        for i in 0..24 {
            if i == if moved_before_window { 8 } else { 20 } {
                world.players[1].as_mut().unwrap().position.x = 3.0;
            }
            world.tick();
        }
        let shooter = player(&world, 0);
        let tick = world.tick_count + 1;
        let command = InputCmd {
            seq: tick,
            view_tick: tick - rewind,
            buttons: FIRE,
            yaw: shooter.yaw,
            pitch: shooter.pitch,
            ..InputCmd::default()
        };
        assert!(world.push_local_input(0, command));
        world.tick();
        player(&world, 1).hp
    };
    assert_eq!(combat::rewind_ticks(40, 1, 255), 13);
    assert_eq!(combat::rewind_ticks(40, 41, 13), 0);
    assert_eq!(combat::rewind_ticks(1, u32::MAX, 13), 2);
    assert_eq!(scenario(0, false), 100);
    assert_eq!(scenario(25, false), 0);
    assert_eq!(scenario(25, true), 100);
}
