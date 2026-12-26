use cs_core::{
    map::DE_MIST_JSON,
    params::DEFAULT_JSON,
    player::{InputCmd, FIRE, RELOAD},
    replica::Replica,
    weapon::Ammo,
    wire::{EventKind, Snapshot},
    world::World,
};

const RELOADS: [(usize, u8); 4] = [(1, 80), (2, 88), (3, 100), (4, 128)];

fn armed(id: usize) -> World {
    let mut host = World::with_defaults(7);
    assert!(host.set_slot(0, 0, 1, 1));
    assert!(host.set_slot(3, 1, 1, 1));
    host.set_online();
    host.round.ticks_left = 1;
    host.tick();
    let gun = host.params.weapons[id].clone();
    let p = host.players[0].as_mut().unwrap();
    if id > 1 {
        p.loadout.equip_primary(&gun);
    }
    let ammo = if id == 1 {
        &mut p.loadout.pistol_ammo
    } else {
        &mut p.loadout.primary_ammo
    };
    *ammo = Ammo { mag: 2, reserve: 3 };
    host.drain_events().for_each(drop);
    host
}

fn advance(host: &mut World, client: &mut Replica, buttons: u16, weapon_sel: u8) -> Snapshot {
    let cmd = InputCmd {
        seq: host.tick_count + 1,
        view_tick: client.view_tick(),
        buttons,
        weapon_sel,
        ..InputCmd::default()
    };
    let packet = client.local_input(&cmd.encode());
    client.tick();
    client.view(0, 1.0);
    let predicted = Snapshot::decode(client.view_bytes()).unwrap();
    assert!(host.push_input(0, &packet));
    host.tick();
    let bytes = host.snapshot(0);
    let truth = Snapshot::decode(&bytes).unwrap();
    assert_eq!(predicted.local.reload_left, truth.local.reload_left);
    assert_eq!(predicted.local.pistol, truth.local.pistol);
    assert_eq!(predicted.local.primary, truth.local.primary);
    assert_eq!(predicted.local.shot_counter, truth.local.shot_counter);
    assert!(client.apply_snapshot(&bytes));
    truth
}

#[test]
fn quicker_reloads_transfer_ammo_and_allow_fire_on_the_exact_tick_on_host_and_replica() {
    for (id, ticks) in RELOADS {
        let mut host = armed(id);
        assert_eq!(host.params.ticks().reload[id], ticks);
        // The Longbow's bolt interval remains independent of its magazine reload.
        assert_eq!(host.params.weapons[4].fire_interval_ticks, 94);
        let mut client = Replica::new(DEFAULT_JSON, DE_MIST_JSON, 7).unwrap();
        assert!(client.apply_snapshot(&host.snapshot(0)));
        let start = advance(&mut host, &mut client, RELOAD, 0);
        assert_eq!(start.local.reload_left, ticks);
        let events: Vec<_> = host.drain_events().collect();
        let reload = events
            .iter()
            .find(|e| e.kind == EventKind::ReloadStart)
            .unwrap();
        assert_eq!(reload.arg, id as u8);
        for left in (1..ticks).rev() {
            let state = advance(&mut host, &mut client, 0, 0);
            assert_eq!(state.local.reload_left, left);
            let ammo = if id == 1 {
                state.local.pistol
            } else {
                state.local.primary
            };
            assert_eq!(ammo, Ammo { mag: 2, reserve: 3 });
            assert_eq!(state.local.shot_counter, 0);
        }
        let ready = advance(&mut host, &mut client, FIRE, 0);
        assert_eq!(ready.local.reload_left, 0);
        assert_eq!(ready.local.shot_counter, 1);
        let ammo = if id == 1 {
            ready.local.pistol
        } else {
            ready.local.primary
        };
        assert_eq!(ammo, Ammo { mag: 4, reserve: 0 });
        let shot = host
            .drain_events()
            .find(|e| e.kind == EventKind::Shot)
            .unwrap();
        assert_eq!(shot.arg, id as u8);
    }
}

#[test]
fn switching_on_reload_completion_cancels_transfer_in_both_simulations() {
    for (id, ticks) in RELOADS {
        let mut host = armed(id);
        let mut client = Replica::new(DEFAULT_JSON, DE_MIST_JSON, 7).unwrap();
        assert!(client.apply_snapshot(&host.snapshot(0)));
        advance(&mut host, &mut client, RELOAD, 0);
        for _ in 1..ticks {
            advance(&mut host, &mut client, 0, 0);
        }
        let end = advance(&mut host, &mut client, FIRE, 3);
        assert_eq!(end.local.reload_left, 0);
        assert_eq!(end.local.shot_counter, 0);
        let ammo = if id == 1 {
            end.local.pistol
        } else {
            end.local.primary
        };
        assert_eq!(ammo, Ammo { mag: 2, reserve: 3 });
    }
}

#[test]
fn old_reload_rules_cannot_resume_a_new_rules_checkpoint() {
    let mut current = World::with_defaults(2619);
    let old = DEFAULT_JSON
        .replace("\"reloadSec\": 1.25,", "\"reloadSec\": 2.2,")
        .replace("\"reloadSec\": 1.375,", "\"reloadSec\": 2.3,")
        .replace("\"reloadSec\": 1.5625,", "\"reloadSec\": 2.5,")
        .replace("\"reloadSec\": 2.0,", "\"reloadSec\": 3.6,");
    let mut previous = World::new(&old, DE_MIST_JSON, 2619).unwrap();
    assert_ne!(current.content_hash(), previous.content_hash());
    assert!(!previous.resume(&current.checkpoint()));
    assert!(!current.resume(&previous.checkpoint()));
}
