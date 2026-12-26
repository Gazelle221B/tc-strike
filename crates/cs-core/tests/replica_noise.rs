//! The client HUD must show the same noise radius as the host for its own player.
use std::collections::{HashMap, VecDeque};

use cs_core::{
    map::DE_MIST_JSON,
    math::Vec3,
    params::DEFAULT_JSON,
    player::{InputCmd, FIRE, FORWARD, JUMP, RELOAD, RIGHT, USE, WALK},
    replica::Replica,
    round::Phase,
    wire::Snapshot,
    world::World,
};

/// A live online host and one client controlling slot 0, joined by a delayed link.
struct Link {
    host: World,
    client: Replica,
    delay: usize,
    up: VecDeque<Option<Vec<u8>>>,
    down: VecDeque<Vec<u8>>,
    seq: u32,
    /// Host level after consuming each input.
    truth: HashMap<u32, u8>,
    /// Client level after predicting each input.
    shown: Vec<(u32, u8)>,
}

fn shown(client: &mut Replica) -> u8 {
    client.view(0, 1.0);
    let view = Snapshot::decode(client.view_bytes()).unwrap();
    view.view.unwrap().noise_level
}

impl Link {
    fn new(delay: usize, setup: impl Fn(&mut World)) -> Self {
        let mut host = World::with_defaults(7);
        assert!(host.set_slot(0, 0, 1, 1) && host.set_slot(3, 1, 1, 1));
        host.set_online();
        host.round.ticks_left = 1;
        host.tick();
        assert_eq!(host.round.phase, Phase::Live);
        setup(&mut host);
        let mut client = Replica::new(DEFAULT_JSON, DE_MIST_JSON, 7).unwrap();
        assert!(client.apply_snapshot(&host.snapshot(0)));
        Self {
            host,
            client,
            delay,
            up: VecDeque::new(),
            down: VecDeque::new(),
            seq: 0,
            truth: HashMap::new(),
            shown: Vec::new(),
        }
    }

    fn step(&mut self, buttons: u16, weapon_sel: u8, lost: bool) {
        self.seq += 1;
        let cmd = InputCmd {
            seq: self.seq,
            buttons,
            weapon_sel,
            view_tick: self.client.view_tick(),
            ..InputCmd::default()
        };
        let packet = self.client.local_input(&cmd.encode());
        self.client.tick();
        let level = shown(&mut self.client);
        self.shown.push((self.seq, level));

        self.up.push_back((!lost).then_some(packet));
        if self.up.len() > self.delay {
            if let Some(packet) = self.up.pop_front().unwrap() {
                assert!(self.host.push_input(0, &packet));
            }
        }
        self.host.tick();
        let snapshot = self.host.snapshot(0);
        let ack = Snapshot::decode(&snapshot).unwrap().header.ack_seq;
        let level = self.host.players[0].as_ref().unwrap().last_noise_level;
        self.truth.entry(ack).or_insert(level);
        // The host sends every other tick.
        if self.host.tick_count.is_multiple_of(2) {
            self.down.push_back(snapshot);
        }
        if self.down.len() > self.delay / 2 {
            let snapshot = self.down.pop_front().unwrap();
            assert!(self.client.apply_snapshot(&snapshot));
        }
    }

    /// Asserts that every prediction matched the host and returns the levels.
    fn verify(&self) -> Vec<u8> {
        let mut compared = 0;
        for (seq, level) in &self.shown {
            if let Some(truth) = self.truth.get(seq) {
                assert_eq!(level, truth, "input {seq}, delay {}", self.delay);
                compared += 1;
            }
        }
        assert!(compared + self.delay + 1 >= self.shown.len());
        self.shown.iter().map(|&(_, level)| level).collect()
    }
}

const DELAYS: [usize; 4] = [0, 1, 6, 14];

fn arm(world: &mut World, id: usize) {
    let weapon = world.params.weapons[id].clone();
    let p = world.players[0].as_mut().unwrap();
    if id > 1 {
        p.loadout.equip_primary(&weapon);
    } else {
        p.loadout.active = id as u8;
    }
}

#[test]
fn every_weapon_shows_its_radius_and_fades_like_the_host() {
    for delay in DELAYS {
        for (id, radius) in [(0, 0), (1, 45), (2, 45), (3, 60), (4, 80)] {
            let mut link = Link::new(delay, |world| arm(world, id));
            for tick in 0..100 {
                link.step(if tick == 4 { FIRE } else { 0 }, 0, false);
            }
            let levels = link.verify();
            assert_eq!(levels[3], 0);
            assert_eq!(levels[4], radius, "weapon {id}");
            for age in 0..95 {
                assert_eq!(levels[4 + age], radius.saturating_sub(age as u8));
            }
        }
    }
}

#[test]
fn steps_landings_and_reloads_match_through_reconciliation() {
    for delay in DELAYS {
        let mut link = Link::new(delay, |world| {
            world.players[0].as_mut().unwrap().loadout.pistol_ammo.mag = 5;
        });
        for tick in 0..260 {
            let buttons = match tick {
                0..=119 => [FORWARD, RIGHT][tick / 24 % 2],
                120 => FORWARD | JUMP,
                121..=179 => 0,
                180 => RELOAD,
                200..=230 => FORWARD | WALK,
                _ => 0,
            };
            link.step(buttons, 0, false);
        }
        let levels = link.verify();
        let steps = levels[..120].iter().filter(|&&level| level == 16).count();
        assert!(steps >= 4, "{steps} footsteps");
        assert_eq!(levels[121..180].iter().max(), Some(&14), "landing");
        assert_eq!(levels[180], 9, "reload");
        assert!(levels[200..].iter().all(|&level| level == 0), "walking");
    }
}

#[test]
fn planting_matches_from_the_first_tick_to_the_announcement() {
    for delay in DELAYS {
        let mut link = Link::new(delay, |world| {
            let site = world.map.sites[0].center();
            world.players[0].as_mut().unwrap().position = Vec3::new(site.x, 0.0, site.z);
            world.round.bomb.carrier = Some(0);
        });
        // Released once: the second attempt starts, and sounds, again.
        for tick in 0..280 {
            link.step(if tick == 40 { 0 } else { USE }, 0, false);
        }
        assert_eq!(link.host.round.phase, Phase::BombPlanted);
        let levels: Vec<_> = link.shown.iter().map(|&(_, level)| level).collect();
        assert_eq!((levels[0], levels[13], levels[14]), (14, 1, 0));
        assert_eq!((levels[41], levels[55]), (14, 0));
        // The plant itself is confirmed by the host rather than predicted.
        let (seq, level) = *link.shown.last().unwrap();
        assert!(level > 100);
        let host = link.host.players[0].as_ref().unwrap().last_noise_level;
        assert_eq!(usize::from(host), usize::from(level) + delay, "input {seq}");
        for (seq, level) in &link.shown[..200] {
            assert_eq!(link.truth[seq], *level, "input {seq}");
        }
    }
}

#[test]
fn a_shot_the_host_never_received_stops_showing() {
    let mut link = Link::new(6, |_| ());
    for tick in 0..60 {
        // Inputs are repeated in three packets, so lose all of them.
        let lost = (10..13).contains(&tick);
        link.step(if tick == 10 { FIRE } else { 0 }, 0, lost);
    }
    let host = link.host.players[0].as_ref().unwrap();
    assert_eq!(host.loadout.shot_counter, 0);
    let levels: Vec<_> = link.shown.iter().map(|&(_, level)| level).collect();
    assert_eq!(levels[10], 45, "predicted at once");
    assert!(levels[32..].iter().all(|&level| level == 0), "{levels:?}");
}

#[test]
fn a_shot_confirmed_before_it_was_predicted_still_shows() {
    let mut link = Link::new(0, |_| ());
    let cmd = InputCmd {
        seq: 1,
        buttons: FIRE,
        ..InputCmd::default()
    };
    let packet = link.client.local_input(&cmd.encode());
    assert!(link.host.push_input(0, &packet));
    link.host.tick();
    assert!(link.client.apply_snapshot(&link.host.snapshot(0)));
    assert_eq!(shown(&mut link.client), 45);
}

#[test]
fn a_new_life_starts_silent() {
    let mut link = Link::new(0, |_| ());
    link.step(FIRE, 0, false);
    assert_eq!(link.verify(), [45]);
    link.host.players[0].as_mut().unwrap().hp = 0;
    link.host.tick();
    assert!(link.client.apply_snapshot(&link.host.snapshot(0)));
    assert_eq!(shown(&mut link.client), 0);
}
