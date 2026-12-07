use cs_core::{
    map::{Aabb, Map, Solid},
    math::Vec3,
    params::Params,
    player::{self, InputCmd, PlayerState, BACK, CROUCH, FORWARD, JUMP},
    world::World,
};

fn runner() -> (Params, Map, PlayerState) {
    let mut world = World::with_defaults(1);
    assert!(world.set_slot(0, 0, 1, 0));
    let mut player = world.players[0].take().unwrap();
    world.map.solids.clear();
    player.position = Vec3::ZERO;
    player.loadout.equip_primary(&world.params.weapons[3]);
    (world.params, world.map, player)
}

fn step(player: &mut PlayerState, map: &Map, params: &Params, buttons: u16) {
    let input = InputCmd {
        buttons,
        ..InputCmd::default()
    };
    let speed = player.loadout.max_speed(params);
    player::step(player, input, map, &params.movement, speed, false);
    player.prev_buttons = buttons;
}

#[test]
fn i08_movement_stays_inside_the_map_and_out_of_solids() {
    let (params, mut map, mut p) = runner();
    map.solids.push(Solid {
        id: "barrier".into(),
        bounds: Aabb {
            min: Vec3::new(-2.0, 0.0, -5.0),
            max: Vec3::new(2.0, 2.2, -4.5),
        },
    });
    let m = &params.movement;
    let max = p.loadout.max_speed(&params);
    for i in 0..700 {
        step(&mut p, &map, &params, if i < 210 { FORWARD } else { BACK });
        assert!(
            p.position.z >= -4.2,
            "walked through obstacle: {:?}",
            p.position
        );
        assert!(
            map.can_occupy(p.position, m.half_width, m.height),
            "{:?}",
            p.position
        );
        assert!(p.velocity.horizontal().length() <= max * 1.1 + 1e-5);
    }
    assert_eq!(p.position.z, map.bounds[3] - m.half_width);
}

#[test]
fn i08_crouch_interpolates_hull_and_eye_over_eight_ticks() {
    let (params, map, mut p) = runner();
    let m = &params.movement;
    for tick in 1..=8 {
        step(&mut p, &map, &params, CROUCH);
        assert_eq!(p.crouch_ticks, tick);
        let expected = m.height + (m.crouch_height - m.height) * f32::from(tick) / 8.0;
        assert!((p.height(m) - expected).abs() < 1e-6);
    }
    assert!((p.eye_height(m) - m.crouch_eye).abs() < 1e-6);
    for _ in 0..8 {
        step(&mut p, &map, &params, 0);
    }
    assert_eq!(p.eye_height(m), m.eye);
}

#[test]
fn i09_reverse_brakes_at_least_twice_as_fast_as_releasing_movement() {
    let (params, map, p) = runner();
    let count = |buttons| {
        let mut p = p.clone();
        let speed = p.loadout.max_speed(&params);
        p.velocity.z = -speed;
        for tick in 1..=64 {
            step(&mut p, &map, &params, buttons);
            if p.velocity.horizontal().length() <= speed * params.combat.accuracy_threshold {
                return tick;
            }
        }
        panic!("never reached the accuracy threshold");
    };
    let coast = count(0);
    let reverse = count(BACK);
    assert!((12..=14).contains(&coast), "{coast}");
    assert_eq!(reverse, 5);
    assert!(2 * reverse <= coast);
}

#[test]
fn i10_jump_reaches_designed_apex_and_requires_a_new_press() {
    let (params, map, mut p) = runner();
    let mut apex: f32 = 0.0;
    let mut left_floor = 0;
    for _ in 0..160 {
        let before = p.grounded;
        step(&mut p, &map, &params, JUMP);
        left_floor += usize::from(before && !p.grounded);
        apex = apex.max(p.position.y);
    }
    assert!((apex - 1.085).abs() <= 0.03, "{apex}");
    assert_eq!(left_floor, 1);
    assert!(p.grounded);
    step(&mut p, &map, &params, 0);
    step(&mut p, &map, &params, JUMP);
    assert!(!p.grounded);
}

#[test]
fn i10_jump_mounts_low_box_but_cannot_mount_mid_box() {
    for (height, mounted) in [(1.0, true), (1.4, false)] {
        let (params, mut map, mut p) = runner();
        map.solids.push(Solid {
            id: "box".into(),
            bounds: Aabb {
                min: Vec3::new(-1.0, 0.0, -2.0),
                max: Vec3::new(1.0, height, 0.0),
            },
        });
        p.position.z = 1.9;
        p.velocity.z = -4.1;
        for i in 0..45 {
            step(
                &mut p,
                &map,
                &params,
                FORWARD | if i == 0 { JUMP } else { 0 },
            );
            assert!(map.can_occupy(
                p.position,
                params.movement.half_width,
                params.movement.height
            ));
        }
        assert_eq!(
            p.position.y == height && p.grounded,
            mounted,
            "height {height}, position {:?}",
            p.position
        );
    }
}

#[test]
fn i08_map_contact_does_not_round_the_hull_into_the_wall() {
    let (params, _, mut p) = runner();
    let map = Map::default();
    let wall = map.solids.iter().find(|solid| solid.id == "H1").unwrap();
    let m = &params.movement;
    p.position = Vec3::new(6.0, 0.0, 17.0);
    for _ in 0..100 {
        step(&mut p, &map, &params, FORWARD);
        let hull = Aabb::player(p.position, m.half_width, m.height);
        assert!(!hull.overlaps(wall.bounds));
    }
    assert_eq!(p.velocity.z, 0.0);
    assert!((p.position.z - 16.3).abs() < 0.00001);
}
