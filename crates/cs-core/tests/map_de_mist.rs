use cs_core::{map::Map, math::Vec3, params::Params};

#[test]
fn i23_all_waypoint_edges_are_walkable() {
    let map = Map::default();
    let m = Params::default().movement;
    for point in &map.waypoints {
        for neighbor in &point.neighbors {
            let other = map.waypoint(neighbor).unwrap();
            assert!(
                map.walkable_segment(point.position(), other.position(), m.half_width, m.height),
                "{} to {}",
                point.id,
                other.id
            );
        }
    }
}

#[test]
fn i23_every_spawn_has_routes_to_both_sites() {
    let map = Map::default();
    let m = Params::default().movement;
    for (spawns, anchor) in [
        (&map.spawns.atk, "atk_spawn"),
        (&map.spawns.def, "def_spawn"),
    ] {
        for &[x, z] in spawns {
            let spawn = Vec3::new(x, 0.0, z);
            assert!(map.can_occupy(spawn, m.half_width, m.height), "{spawn:?}");
            assert!(map.walkable_segment(
                spawn,
                map.waypoint(anchor).unwrap().position(),
                m.half_width,
                m.height
            ));
            for site in &map.sites {
                assert!(map.path(anchor, &site.waypoint).is_some());
            }
        }
    }
    for defense in &map.defense {
        assert!(map.can_occupy(defense.position, m.half_width, m.height));
    }
}

#[test]
fn i23_opposing_spawns_and_site_centers_have_no_line_of_sight() {
    let map = Map::default();
    let eye = Params::default().movement.eye;
    for &[ax, az] in &map.spawns.atk {
        for &[dx, dz] in &map.spawns.def {
            assert!(
                !map.los(Vec3::new(ax, eye, az), Vec3::new(dx, eye, dz)),
                "{ax},{az} to {dx},{dz}"
            );
        }
    }
    let offset = Vec3::new(0.0, eye, 0.0);
    assert!(!map.los(
        map.sites[0].center() + offset,
        map.sites[1].center() + offset
    ));
}
