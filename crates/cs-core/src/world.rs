use std::{cmp::Reverse, collections::VecDeque};

use serde::Serialize;

use crate::{
    bot::{self, BotMemory},
    combat::{self, Damage, History, HitPart, Pose, MAX_SLOTS},
    map::{Map, DE_MIST_JSON},
    math::{fnv1a32_continue, hash32, Pcg32, Vec3, FNV_OFFSET},
    params::{Params, TickTimes, DEFAULT_JSON},
    player::{self, InputCmd, PlayerState, SlotKind, USE},
    round::{Bomb, BombState, Phase, Round, Team},
    shutters::ShutterState,
    tactics::{Gadget, Tactics},
    weapon::{self, Ammo, Loadout, ShotIntent},
    wire::{
        self, Checkpoint, CheckpointPlayer, Command, Event, EventKind, Snapshot, SnapshotHeader,
        SnapshotLocal, SnapshotPlayer, ViewExtra, MAX_VIEW_LEN, NONE, PROTO,
    },
};

const MAX_QUEUE: usize = 8;
const REPEAT_TICKS: u8 = 8;
const MAX_COMMANDS: usize = MAX_SLOTS * MAX_QUEUE;
const MAX_EVENTS: usize = 1024;
pub(crate) const ARMOR_ITEM: u8 = 10;
/// Separates builds whose rules differ while params and map stay the same.
const RULES_TAG: &[u8] = b"operations/3";
/// Team intel reaches every teammate, unlike sound.
const INTEL_RADIUS: f32 = 1000.0;

#[derive(Clone, Debug, Default, Serialize)]
struct InputState {
    pending: VecDeque<InputCmd>,
    last: Option<InputCmd>,
    age: u8,
}

/// How far an event carries from its source.
fn noise_radius(params: &Params, kind: EventKind, arg: u8) -> f32 {
    let noise = &params.noise;
    match kind {
        EventKind::Footstep => noise.footstep_radius,
        EventKind::Land => noise.land_radius,
        EventKind::Shot => params
            .weapons
            .get(usize::from(arg))
            .map_or(0.0, |w| w.noise_radius),
        EventKind::ReloadStart => noise.reload_radius,
        EventKind::PlantStart | EventKind::DefuseStart => noise.interact_radius,
        EventKind::Planted | EventKind::Exploded | EventKind::BombBeep => f32::INFINITY,
        _ => 0.0,
    }
}

/// The radius as the source player's HUD level, which then fades by 1 per tick.
pub(crate) fn noise_level(params: &Params, kind: EventKind, arg: u8) -> u8 {
    noise_radius(params, kind, arg).clamp(0.0, 255.0) as u8
}

fn newer(seq: u32, previous: u32) -> bool {
    (1..=i32::MAX as u32).contains(&seq.wrapping_sub(previous))
}

impl InputState {
    fn consume(&mut self, yaw: u16, pitch: i16, tick: u32) -> InputCmd {
        if let Some(cmd) = self.pending.pop_front() {
            self.last = Some(cmd);
            self.age = 0;
            return cmd;
        }
        self.age = self.age.saturating_add(1);
        if let Some(last) = self.last.filter(|_| self.age <= REPEAT_TICKS) {
            return InputCmd {
                weapon_sel: 0,
                ..last
            };
        }
        InputCmd {
            yaw,
            pitch,
            view_tick: tick,
            ..InputCmd::default()
        }
    }
}

#[derive(Clone, Copy, Serialize)]
pub(crate) struct BotNoise {
    pub team: Team,
    pub position: Vec3,
    pub radius: f32,
    pub tick: u32,
}

pub struct World {
    pub params: Params,
    pub map: Map,
    pub players: [Option<PlayerState>; MAX_SLOTS],
    pub round: Round,
    pub tick_count: u32,
    pub epoch: u8,
    pub seed: u32,
    pub fast_forward: bool,
    timings: TickTimes,
    content_hash: u32,
    solo: bool,
    inputs: [InputState; MAX_SLOTS],
    commands: Vec<(u8, Command)>,
    bots: [BotMemory; MAX_SLOTS],
    bot_noises: VecDeque<BotNoise>,
    tactics: Tactics,
    history: History,
    events: VecDeque<Event>,
    buy_start: Checkpoint,
    view_buffer: [u8; MAX_VIEW_LEN],
    view_len: usize,
}

impl World {
    pub fn new(params_json: &str, map_json: &str, seed: u32) -> Result<Self, String> {
        let params = Params::from_json(params_json)?;
        let map = Map::from_json(map_json)?;
        // Ignore checkout CRs so Pages and Windows agree on rooms and replays.
        // Valid JSON strings can only contain an escaped CR, which stays intact.
        let hash = params_json
            .split('\r')
            .chain(map_json.split('\r'))
            .fold(FNV_OFFSET, |hash, text| {
                fnv1a32_continue(hash, text.as_bytes())
            });
        let hash = fnv1a32_continue(fnv1a32_continue(hash, &[PROTO]), RULES_TAG);
        Self::from_config(params, map, seed, hash)
    }

    pub fn with_defaults(seed: u32) -> Self {
        Self::new(DEFAULT_JSON, DE_MIST_JSON, seed).expect("embedded world data is valid")
    }

    fn from_config(params: Params, map: Map, seed: u32, content_hash: u32) -> Result<Self, String> {
        let m = &params.movement;
        let [west, east, north, south] = map.bounds;
        if east - west <= 2.0 * m.half_width
            || south - north <= 2.0 * m.half_width
            || map
                .spawns
                .atk
                .iter()
                .chain(&map.spawns.def)
                .any(|&[x, z]| !map.can_occupy(Vec3::new(x, 0.0, z), m.half_width, m.height))
        {
            return Err("map does not accommodate player spawns".into());
        }
        if map
            .shutters
            .iter()
            .any(|slot| slot.bounds.max.y - slot.bounds.min.y >= m.crouch_height)
        {
            return Err("a shutter is taller than a crouched player".into());
        }
        let timings = params.ticks();
        let mut world = Self {
            round: Round::new(timings.buy),
            players: std::array::from_fn(|_| None),
            params,
            map,
            timings,
            tick_count: 0,
            epoch: 0,
            seed,
            fast_forward: false,
            content_hash,
            solo: false,
            inputs: Default::default(),
            commands: Vec::new(),
            bots: Default::default(),
            bot_noises: VecDeque::new(),
            tactics: Tactics::default(),
            history: History::default(),
            events: VecDeque::new(),
            buy_start: Checkpoint {
                tick: 0,
                seed,
                content_hash,
                epoch: 0,
                round_no: 1,
                scores: [0; 2],
                losses: [0; 2],
                solo: false,
                players: Vec::new(),
            },
            view_buffer: [0; MAX_VIEW_LEN],
            view_len: 0,
        };
        world.round.bomb.position = world.map_center();
        world.record_poses();
        Ok(world)
    }

    pub fn content_hash(&self) -> u32 {
        self.content_hash
    }

    pub fn set_solo(&mut self, solo: bool) -> bool {
        if self.tick_count != 0 || self.round.phase != Phase::Buy {
            return false;
        }
        self.solo = solo;
        self.round.ticks_left = self.buy_duration();
        self.buy_start.solo = solo;
        true
    }

    /// Tactical rules are off by default and fixed once a round goes live.
    pub fn set_operations(&mut self, enabled: bool) -> bool {
        if self.round.phase != Phase::Buy {
            return false;
        }
        self.tactics.set_enabled(enabled);
        true
    }

    pub fn tactics(&self) -> &Tactics {
        &self.tactics
    }

    /// Packed events for every gadget deployed this round, expired ones included,
    /// in their original order and with their original ticks.
    pub fn operations(&self) -> Vec<u8> {
        let mut events = Vec::new();
        for device in self.tactics.devices() {
            let mut record = |kind, slot_b, tick: u32| {
                let event = Event {
                    kind,
                    slot_a: device.owner,
                    slot_b,
                    arg: 0,
                    pos_cm: wire::to_cm(device.center),
                    tick_lo: tick as u16,
                };
                events.push((self.tick_count.wrapping_sub(tick), event));
            };
            record(device.kind.event(), NONE, device.tick);
            if let Some((destroyer, tick)) = device.ended.filter(|_| device.kind == Gadget::Anchor)
            {
                record(EventKind::Disarm, destroyer, tick);
            }
        }
        // Oldest first; a deployment precedes a disarm from the same tick.
        events.sort_by_key(|&(age, event)| (Reverse(age), event.kind == EventKind::Disarm));
        events
            .into_iter()
            .flat_map(|(_, event)| event.encode())
            .collect()
    }

    fn withdraw_devices(&mut self, slot: u8) {
        for center in self.tactics.withdraw(slot, self.tick_count) {
            self.emit(EventKind::Disarm, slot, NONE, 0, center);
        }
    }

    pub fn set_online(&mut self) {
        if self.tick_count == 0 {
            self.set_solo(false);
        }
        self.solo = false;
        self.fast_forward = false;
        self.buy_start.solo = false;
    }

    pub fn set_epoch(&mut self, epoch: u8) {
        self.epoch = epoch;
        self.buy_start.epoch = epoch;
    }

    fn buy_duration(&self) -> u16 {
        if self.solo && self.round.number == 1 {
            self.timings.first_buy
        } else {
            self.timings.buy
        }
    }

    fn spawn_state(
        &self,
        team: Team,
        kind: SlotKind,
        difficulty: u8,
        spawn_index: u8,
    ) -> PlayerState {
        let spawns = match team {
            Team::Atk => &self.map.spawns.atk,
            Team::Def => &self.map.spawns.def,
        };
        let [x, z] = spawns[usize::from(spawn_index)];
        PlayerState {
            team,
            kind,
            difficulty,
            spawn_index,
            position: Vec3::new(x, 0.0, z),
            velocity: Vec3::ZERO,
            yaw: if team == Team::Atk { 0 } else { 32768 },
            pitch: 0,
            hp: 100,
            armor: 0,
            money: self.params.economy.start_money,
            grounded: true,
            crouch_ticks: 0,
            prev_buttons: 0,
            loadout: Loadout::new(&self.params),
            kills: 0,
            deaths: 0,
            footstep_distance: 0.0,
            last_noise_level: 0,
            ready: false,
        }
    }

    pub fn set_slot(&mut self, slot: u8, team: u8, kind: u8, difficulty: u8) -> bool {
        let i = usize::from(slot);
        let Some(team) = Team::from_byte(team) else {
            return false;
        };
        if i >= MAX_SLOTS || kind > 2 || difficulty > 2 {
            return false;
        }
        if kind == 0 {
            if let Some(player) = self.players[i].take() {
                if self.round.bomb.carrier == Some(slot) {
                    self.drop_bomb(slot, player.position);
                }
                self.withdraw_devices(slot);
                self.reset_slot_input(slot);
                self.update_checkpoint_slot(slot);
                self.history.clear_slot(i);
            }
            return true;
        }

        let kind = if kind == 1 {
            SlotKind::Human
        } else {
            SlotKind::Bot
        };
        if let Some(player) = self.players[i].as_mut().filter(|p| p.team == team) {
            if player.kind != kind || player.difficulty != difficulty {
                player.kind = kind;
                player.difficulty = difficulty;
                player.ready = false;
                player.prev_buttons = 0;
                self.reset_slot_input(slot);
                if let Some(saved) = self.buy_start.players.iter_mut().find(|p| p.slot == slot) {
                    saved.kind = kind;
                    saved.difficulty = difficulty;
                }
            }
            return true;
        }
        let mut used = [false; 5];
        for player in self.players.iter().flatten().filter(|p| p.team == team) {
            used[usize::from(player.spawn_index)] = true;
        }
        let Some(spawn_index) = used[..usize::from(self.params.round.team_size)]
            .iter()
            .position(|taken| !taken)
        else {
            return false;
        };
        if self.round.bomb.carrier == Some(slot) {
            if let Some(player) = &self.players[i] {
                self.drop_bomb(slot, player.position);
            }
        }
        self.withdraw_devices(slot);
        self.players[i] = Some(self.spawn_state(team, kind, difficulty, spawn_index as u8));
        self.reset_slot_input(slot);
        self.update_checkpoint_slot(slot);
        self.history.clear_slot(i);
        self.record_poses();
        true
    }

    fn reset_slot_input(&mut self, slot: u8) {
        self.inputs[usize::from(slot)] = InputState::default();
        self.bots[usize::from(slot)] = BotMemory::default();
        self.commands.retain(|&(queued, _)| queued != slot);
    }

    pub fn push_input(&mut self, slot: u8, bytes: &[u8]) -> bool {
        let Some(commands) = wire::decode_input_packet(bytes) else {
            return false;
        };
        self.queue_inputs(slot, &commands)
    }

    pub fn push_local_input(&mut self, slot: u8, cmd: InputCmd) -> bool {
        self.queue_inputs(slot, &[cmd])
    }

    fn queue_inputs(&mut self, slot: u8, commands: &[InputCmd]) -> bool {
        let i = usize::from(slot);
        if !self
            .players
            .get(i)
            .and_then(Option::as_ref)
            .is_some_and(|p| p.kind == SlotKind::Human && p.alive())
            || !commands.iter().all(|cmd| cmd.valid())
            || !commands
                .windows(2)
                .all(|pair| newer(pair[1].seq, pair[0].seq))
        {
            return false;
        }
        let input = &mut self.inputs[i];
        let previous = input.pending.back().copied().or(input.last);
        let fresh = commands
            .iter()
            .copied()
            .filter(|cmd| previous.is_none_or(|previous| newer(cmd.seq, previous.seq)));
        let before = input.pending.len();
        input.pending.extend(fresh.take(MAX_QUEUE - before));
        if input.pending.len() == before {
            return false;
        }
        if input.pending.len() > 6 {
            input.pending.drain(..input.pending.len() - 2);
        }
        true
    }

    pub fn command(&mut self, slot: u8, kind: u8, arg: u8) -> bool {
        let Some(player) = self.players.get(usize::from(slot)).and_then(Option::as_ref) else {
            return false;
        };
        if !player.alive() {
            return false;
        }
        let Some(command) = Command::decode(kind, arg) else {
            if kind == 1 {
                self.emit(EventKind::BuyDenied, slot, NONE, 4, player.position);
            }
            return false;
        };
        let denial = if self.round.phase != Phase::Buy {
            Some(1)
        } else if self.commands.len() == MAX_COMMANDS {
            Some(5)
        } else {
            let (mut money, mut armor) = (player.money, player.armor);
            for &(_, queued) in self
                .commands
                .iter()
                .filter(|&&(queued_slot, _)| queued_slot == slot)
            {
                for item in self
                    .purchase_items(queued, money, armor)
                    .into_iter()
                    .flatten()
                {
                    money -= self.price(item);
                    if item == ARMOR_ITEM {
                        armor = 100;
                    }
                }
            }
            let items = self.purchase_items(command, money, armor);
            if command == Command::Ready || items[0].is_some() {
                None
            } else if command == Command::Buy(ARMOR_ITEM) && armor == 100 {
                Some(3)
            } else {
                Some(2)
            }
        };
        if let Some(reason) = denial {
            self.emit(EventKind::BuyDenied, slot, NONE, reason, player.position);
            return false;
        }
        self.commands.push((slot, command));
        true
    }

    fn price(&self, id: u8) -> u16 {
        if id == ARMOR_ITEM {
            self.params.economy.armor_price
        } else {
            self.params.weapons[usize::from(id)].price
        }
    }

    fn purchase_items(&self, command: Command, money: u16, armor: u8) -> [Option<u8>; 2] {
        match command {
            Command::Buy(id) if money >= self.price(id) && (id != ARMOR_ITEM || armor < 100) => {
                [Some(id), None]
            }
            Command::AutoBuy => {
                let primary = (2..=4).rev().find(|&id| money >= self.price(id));
                let left = money - primary.map_or(0, |id| self.price(id));
                let armor = (armor < 100 && left >= self.price(ARMOR_ITEM)).then_some(ARMOR_ITEM);
                if primary.is_some() {
                    [primary, armor]
                } else {
                    [armor, None]
                }
            }
            _ => [None, None],
        }
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn flush_buy_commands(&mut self) {
        let mut pending = Vec::new();
        self.apply_commands(&mut pending);
        for event in pending {
            self.publish(event);
        }
    }

    fn apply_commands(&mut self, pending: &mut Vec<Event>) {
        let commands = std::mem::take(&mut self.commands);
        if self.round.phase != Phase::Buy {
            return;
        }
        for (slot, command) in commands {
            let index = usize::from(slot);
            let Some(player) = self.players[index].as_ref().filter(|player| player.alive()) else {
                continue;
            };
            if command == Command::Ready {
                self.players[index]
                    .as_mut()
                    .expect("slot is occupied")
                    .ready = true;
                continue;
            }
            let items = self.purchase_items(command, player.money, player.armor);
            for item in items.into_iter().flatten() {
                let cost = self.price(item);
                let player = self.players[index].as_mut().expect("slot is occupied");
                player.money -= cost;
                if item == ARMOR_ITEM {
                    player.armor = 100;
                } else {
                    player
                        .loadout
                        .equip_primary(&self.params.weapons[usize::from(item)]);
                }
                let position = player.position;
                pending.push(self.event(EventKind::Purchase, slot, NONE, item, position));
            }
        }
    }

    fn poses(&self) -> [Option<Pose>; MAX_SLOTS] {
        std::array::from_fn(|i| {
            self.players[i]
                .as_ref()
                .filter(|p| p.alive())
                .map(|p| Pose {
                    position: p.position,
                    height: p.height(&self.params.movement),
                })
        })
    }

    fn record_poses(&mut self) {
        self.history.record(self.tick_count, self.poses());
    }

    fn map_center(&self) -> Vec3 {
        let [west, east, north, south] = self.map.bounds;
        Vec3::new((west + east) * 0.5, 0.0, (north + south) * 0.5)
    }

    fn event(&self, kind: EventKind, a: u8, b: u8, arg: u8, position: Vec3) -> Event {
        Event {
            kind,
            slot_a: a,
            slot_b: b,
            arg,
            pos_cm: wire::to_cm(position),
            tick_lo: self.tick_count as u16,
        }
    }

    fn emit(&mut self, kind: EventKind, a: u8, b: u8, arg: u8, position: Vec3) {
        let event = self.event(kind, a, b, arg, position);
        self.publish(event);
    }

    fn publish(&mut self, event: Event) {
        let radius = self.noise_radius(event);
        let level = noise_level(&self.params, event.kind, event.arg);
        if radius > 0.0 && radius.is_finite() {
            if let Some(Some(player)) = self.players.get(usize::from(event.slot_a)) {
                // Shot carries the impact for tracers. Hearing starts at the shooter.
                let position = if event.kind == EventKind::Shot {
                    player.position
                } else {
                    wire::from_cm(event.pos_cm)
                };
                self.bot_noises.push_back(BotNoise {
                    team: player.team,
                    position,
                    radius,
                    tick: self.tick_count,
                });
            }
        }
        if let Some(Some(player)) = self.players.get_mut(usize::from(event.slot_a)) {
            player.last_noise_level = player.last_noise_level.max(level);
        }
        if self.events.len() == MAX_EVENTS {
            self.events.pop_front();
        }
        self.events.push_back(event);
    }

    pub fn drain_events(&mut self) -> impl Iterator<Item = Event> + '_ {
        self.events.drain(..)
    }

    pub fn take_events(&mut self) -> Vec<u8> {
        self.drain_events().flat_map(Event::encode).collect()
    }

    pub(crate) fn bot_noises(&self) -> impl DoubleEndedIterator<Item = &BotNoise> {
        self.bot_noises.iter()
    }

    pub fn noise_radius(&self, event: Event) -> f32 {
        noise_radius(&self.params, event.kind, event.arg)
    }
}

impl World {
    pub fn tick(&mut self) {
        // 1. Advance the clock.
        self.tick_count = self.tick_count.wrapping_add(1);
        self.round.ticks_left = self.round.ticks_left.saturating_sub(1);
        let alive_at_start = self
            .players
            .each_ref()
            .map(|p| p.as_ref().is_some_and(PlayerState::alive));

        // 2. Resolve one input per slot against the same pre-movement state.
        self.bot_noises.retain(|noise| {
            self.tick_count.wrapping_sub(noise.tick) <= u32::from(self.params.bots.perception_ticks)
        });
        let mut memories = std::mem::take(&mut self.bots);
        let inputs: [InputCmd; MAX_SLOTS] = std::array::from_fn(|i| {
            if self.players[i]
                .as_ref()
                .is_some_and(|p| p.kind == SlotKind::Bot && p.alive())
            {
                bot::think(self, i as u8, &mut memories[i])
            } else {
                self.input_for_tick(i)
            }
        });
        for (i, memory) in memories.iter_mut().enumerate() {
            if self.players[i]
                .as_ref()
                .is_some_and(|p| p.kind == SlotKind::Bot && p.alive())
            {
                for item in bot::purchases(self, i, memory).into_iter().flatten() {
                    self.command(i as u8, 1, item);
                }
            }
        }
        self.bots = memories;
        // 3. Apply queued commands in arrival order.
        let mut pending = Vec::new();
        self.apply_commands(&mut pending);
        // 4. Update movement and weapons, collecting shots without applying damage.
        let mut shots = Vec::new();
        let defuser = self.select_defuser(&inputs);
        for i in 0..MAX_SLOTS {
            if alive_at_start[i] {
                self.step_player(i as u8, inputs[i], defuser, &mut shots, &mut pending);
            }
        }
        // 5. Resolve all collected shots against the same set of living targets.
        let shutters = self.resolve_shots(shots, alive_at_start, &mut pending);
        self.detect_movement(&mut pending);
        // 6. Progress the objective after combat deaths.
        self.advance_bomb(&inputs, &mut pending);
        // Shutters open only now, so this whole tick saw them as they were.
        self.map.set_shutter_state(shutters);
        // 7. Publish noises and events in deterministic order.
        for event in pending {
            self.publish(event);
        }
        // 8. Evaluate outcomes and advance the round.
        self.advance_round();
        self.fast_forward = self.solo
            && self
                .players
                .iter()
                .flatten()
                .any(|p| p.kind == SlotKind::Human)
            && !self
                .players
                .iter()
                .flatten()
                .any(|p| p.kind == SlotKind::Human && p.alive());
        // 9. Record final poses.
        self.record_poses();
    }

    fn input_for_tick(&mut self, i: usize) -> InputCmd {
        let Some(player) = self.players[i].as_ref().filter(|p| p.alive()) else {
            return InputCmd::default();
        };
        self.inputs[i].consume(player.yaw, player.pitch, self.tick_count)
    }

    fn step_player(
        &mut self,
        slot: u8,
        input: InputCmd,
        defuser: Option<u8>,
        shots: &mut Vec<ShotIntent>,
        pending: &mut Vec<Event>,
    ) {
        let i = usize::from(slot);
        let planting = input.down(USE) && self.can_plant(slot);
        let interacting = planting || defuser == Some(slot);
        let fighting = matches!(self.round.phase, Phase::Live | Phase::BombPlanted);
        let player = self.players[i].as_mut().expect("alive slot is occupied");
        let speed = player.loadout.max_speed(&self.params);
        let steps = player::step(
            player,
            input,
            &self.map,
            &self.params.movement,
            speed,
            !fighting || interacting,
        );
        let actions = weapon::step(
            player,
            input,
            &self.params,
            &self.timings,
            self.seed,
            slot,
            fighting && !interacting,
        );
        let previous = std::mem::replace(&mut player.prev_buttons, input.buttons);
        player.last_noise_level = player.last_noise_level.saturating_sub(1);
        let pos = player.position;
        let weapon = player.loadout.active;
        let noise = &self.params.noise;
        let footsteps = player::footsteps(player, input, steps.distance, speed, noise);
        if let Some(shot) = actions.shot {
            shots.push(shot);
        }
        if steps.land_speed > noise.land_min_speed {
            pending.push(self.event(EventKind::Land, slot, NONE, 0, pos));
        }
        for _ in 0..footsteps {
            pending.push(self.event(EventKind::Footstep, slot, NONE, 0, pos));
        }
        if actions.dry_fire {
            pending.push(self.event(EventKind::DryFire, slot, NONE, weapon, pos));
        }
        if actions.reload_started {
            pending.push(self.event(EventKind::ReloadStart, slot, NONE, weapon, pos));
        }
        if fighting && !interacting {
            self.deploy_gadget(slot, input, previous, pending);
        }
    }

    fn deploy_gadget(
        &mut self,
        slot: u8,
        input: InputCmd,
        previous: u16,
        pending: &mut Vec<Event>,
    ) {
        let Some(kind) = self.tactics.requested(slot, input, previous) else {
            return;
        };
        let player = self.players[usize::from(slot)]
            .as_ref()
            .expect("alive slot is occupied");
        let (team, eye) = (player.team, player.eye(&self.params.movement));
        // A throw with nowhere to land keeps its charge.
        if let Some(center) = kind.place(&self.map, eye, player.yaw, player.pitch) {
            self.tactics
                .deploy(kind, slot, team, center, self.tick_count);
            pending.push(self.event(kind.event(), slot, NONE, 0, center));
        }
    }

    fn detect_movement(&mut self, pending: &mut Vec<Event>) {
        if !matches!(self.round.phase, Phase::Live | Phase::BombPlanted) {
            return;
        }
        let found = self
            .tactics
            .detect(self.tick_count, &self.map, &self.params, &self.players);
        for (owner, target) in found {
            let enemy = self.players[usize::from(target)]
                .as_ref()
                .expect("detected target exists");
            let (team, position) = (enemy.team, enemy.position);
            pending.push(self.event(EventKind::Reveal, owner, target, 0, position));
            // Bots receive the revealed position as a one-off contact, not a track.
            self.bot_noises.push_back(BotNoise {
                team,
                position,
                radius: INTEL_RADIUS,
                tick: self.tick_count,
            });
        }
    }

    /// Returns the shutters as these shots leave them.
    fn resolve_shots(
        &mut self,
        shots: Vec<ShotIntent>,
        alive: [bool; MAX_SLOTS],
        pending: &mut Vec<Event>,
    ) -> ShutterState {
        let mut shutters = self.map.shutter_state();
        let current = self.poses();
        let mut totals = [Damage::default(); MAX_SLOTS];
        let mut credit: [Option<(u16, u32, ShotIntent, HitPart)>; MAX_SLOTS] = [None; MAX_SLOTS];
        for shot in shots {
            let shooter = self.players[usize::from(shot.slot)]
                .as_ref()
                .expect("collected shot has shooter");
            let rewind = if self.solo || shooter.kind == SlotKind::Bot {
                0
            } else {
                combat::rewind_ticks(
                    self.tick_count,
                    shot.view_tick,
                    self.params.max_rewind_ticks,
                )
            };
            let past_tick = self.tick_count.wrapping_sub(rewind);
            let targets = self.players.iter().enumerate().filter_map(|(i, player)| {
                if !alive[i] {
                    return None;
                }
                let player = player.as_ref()?;
                let pose = if rewind == 0 {
                    current[i]
                } else {
                    self.history.pose(past_tick, i).or(current[i])
                }?;
                Some((i as u8, player.team, pose))
            });
            let weapon = &self.params.weapons[usize::from(shot.weapon)];
            let ray = combat::trace(
                &self.map,
                shot,
                weapon,
                &self.params.combat,
                shooter.team,
                targets,
            );
            pending.push(self.event(EventKind::Shot, shot.slot, NONE, shot.weapon, ray.impact));
            let path = (
                shot.origin,
                shot.direction,
                (ray.impact - shot.origin).length(),
            );
            let struck = self
                .tactics
                .strike(shot.slot, shooter.team, path, self.tick_count);
            for (owner, center) in struck {
                pending.push(self.event(EventKind::Disarm, owner, shot.slot, 0, center));
            }
            if let Some(hit) = ray.hit {
                let target = usize::from(hit.slot);
                let armor = self.players[target]
                    .as_ref()
                    .expect("hit target exists")
                    .armor;
                let damage = combat::damage(weapon, hit.part, hit.distance, armor);
                totals[target].hp = totals[target].hp.saturating_add(damage.hp);
                totals[target].armor = totals[target].armor.saturating_add(damage.armor);
                let tie = hash32(self.seed, shot.slot, self.tick_count);
                if credit[target].is_none_or(|(hp, hash, _, _)| (damage.hp, tie) > (hp, hash)) {
                    credit[target] = Some((damage.hp, tie, shot, hit.part));
                }
                let kind = if hit.part == HitPart::Head {
                    EventKind::HitHead
                } else {
                    EventKind::HitBody
                };
                pending.push(self.event(
                    kind,
                    shot.slot,
                    hit.slot,
                    damage.hp.min(255) as u8,
                    ray.impact,
                ));
            } else if shot.weapon != weapon::BLADE && self.tactics.enabled() {
                if let Some(index) =
                    self.map
                        .struck_shutter(shot.origin, shot.direction, weapon.range)
                {
                    shutters.hit(index);
                }
            }
        }
        for (i, damage) in totals.into_iter().enumerate() {
            if let Some(player) = self.players[i].as_mut().filter(|p| p.alive()) {
                combat::apply_damage(player, damage);
                if !player.alive() {
                    let pos = player.position;
                    self.mark_dead(i);
                    if let Some((_, _, shot, part)) = credit[i] {
                        let reward = self.params.weapons[usize::from(shot.weapon)].kill_reward;
                        let killer = self.players[usize::from(shot.slot)]
                            .as_mut()
                            .expect("collected shot has shooter");
                        killer.kills = killer.kills.saturating_add(1);
                        self.reward(shot.slot, reward);
                        let arg = shot.weapon | if part == HitPart::Head { 0x80 } else { 0 };
                        pending.push(self.event(EventKind::Kill, shot.slot, i as u8, arg, pos));
                    }
                }
            }
        }
        shutters
    }

    fn reward(&mut self, slot: u8, amount: u16) {
        if let Some(player) = &mut self.players[usize::from(slot)] {
            player.money = player
                .money
                .saturating_add(amount)
                .min(self.params.economy.max_money);
        }
    }

    fn mark_dead(&mut self, i: usize) {
        let player = self.players[i].as_mut().expect("dead player occupies slot");
        player.hp = 0;
        player.armor = 0;
        player.velocity = Vec3::ZERO;
        player.ready = false;
        player.deaths = player.deaths.saturating_add(1);
        let shot_counter = player.loadout.shot_counter;
        player.loadout = Loadout::new(&self.params);
        player.loadout.shot_counter = shot_counter;
        // Keep the last consumed sequence for snapshot acknowledgement.
        self.inputs[i].pending.clear();
    }

    fn alive(&self, slot: u8) -> Option<&PlayerState> {
        self.players
            .get(usize::from(slot))?
            .as_ref()
            .filter(|p| p.alive())
    }

    pub(crate) fn can_plant(&self, slot: u8) -> bool {
        self.round.phase == Phase::Live
            && self.round.bomb.state == BombState::Carried
            && self.round.bomb.carrier == Some(slot)
            && self.alive(slot).is_some_and(|p| {
                p.team == Team::Atk && p.grounded && self.map.site_at(p.position).is_some()
            })
    }

    pub(crate) fn can_defuse(&self, slot: u8) -> bool {
        self.round.phase == Phase::BombPlanted
            && self.round.bomb.state == BombState::Planted
            && self.alive(slot).is_some_and(|p| {
                let bomb = self.round.bomb.position;
                p.team == Team::Def
                    && (p.position - bomb).length() <= self.params.bomb.defuse_radius
                    && self.map.los(
                        p.eye(&self.params.movement),
                        bomb + Vec3::new(0.0, 0.10, 0.0),
                    )
            })
    }

    fn can_pick_up(&self, slot: u8) -> bool {
        self.round.phase == Phase::Live
            && self.round.bomb.state == BombState::Dropped
            && self.alive(slot).is_some_and(|p| {
                p.team == Team::Atk
                    && (p.position - self.round.bomb.position).length()
                        <= self.params.bomb.pickup_radius
            })
    }

    fn select_defuser(&self, inputs: &[InputCmd; MAX_SLOTS]) -> Option<u8> {
        let eligible = |slot: u8| inputs[usize::from(slot)].down(USE) && self.can_defuse(slot);
        self.round
            .bomb
            .defuser
            .filter(|&slot| eligible(slot))
            .or_else(|| (0..MAX_SLOTS as u8).find(|&slot| eligible(slot)))
    }

    fn set_bomb_dropped(&mut self, position: Vec3) {
        let down = Vec3::new(0.0, -1.0, 0.0);
        let distance = self
            .map
            .raycast(position, down, position.y)
            .unwrap_or(position.y);
        self.round.bomb.state = BombState::Dropped;
        self.round.bomb.carrier = None;
        self.round.bomb.plant_progress = 0;
        self.round.bomb.position = position + down * distance;
    }

    fn drop_bomb(&mut self, slot: u8, position: Vec3) {
        self.set_bomb_dropped(position);
        self.emit(
            EventKind::BombDropped,
            slot,
            NONE,
            0,
            self.round.bomb.position,
        );
    }

    fn advance_bomb(&mut self, inputs: &[InputCmd; MAX_SLOTS], pending: &mut Vec<Event>) {
        if self.round.phase == Phase::Live {
            if let Some(slot) = self.round.bomb.carrier {
                let player = self.players[usize::from(slot)]
                    .as_ref()
                    .expect("carrier has a slot");
                self.round.bomb.position = player.position;
                if !player.alive() {
                    self.set_bomb_dropped(player.position);
                    pending.push(self.event(
                        EventKind::BombDropped,
                        slot,
                        NONE,
                        0,
                        self.round.bomb.position,
                    ));
                }
            }
            if let Some(slot) = (0..MAX_SLOTS as u8).find(|&slot| self.can_pick_up(slot)) {
                self.round.bomb.state = BombState::Carried;
                self.round.bomb.carrier = Some(slot);
                let position = self.players[usize::from(slot)]
                    .as_ref()
                    .expect("picker has a slot")
                    .position;
                self.round.bomb.position = position;
                pending.push(self.event(EventKind::BombPicked, slot, NONE, 0, position));
            }
            if let Some(slot) = self
                .round
                .bomb
                .carrier
                .filter(|&slot| inputs[usize::from(slot)].down(USE) && self.can_plant(slot))
            {
                let position = self.round.bomb.position;
                if self.round.bomb.plant_progress == 0 {
                    pending.push(self.event(EventKind::PlantStart, slot, NONE, 0, position));
                }
                self.round.bomb.plant_progress += 1;
                if self.round.bomb.plant_progress == self.timings.plant {
                    self.round.bomb.state = BombState::Planted;
                    self.round.bomb.carrier = None;
                    self.reward(slot, self.params.economy.objective_reward);
                    pending.push(self.event(EventKind::Planted, slot, NONE, 0, position));
                }
            } else {
                self.round.bomb.plant_progress = 0;
            }
        } else if self.round.phase == Phase::BombPlanted {
            self.advance_planted_bomb(inputs, pending);
        }
    }

    fn advance_planted_bomb(&mut self, inputs: &[InputCmd; MAX_SLOTS], pending: &mut Vec<Event>) {
        let candidate = self.select_defuser(inputs);
        let pos = self.round.bomb.position;
        if candidate != self.round.bomb.defuser {
            self.round.bomb.defuse_progress = 0;
            self.round.bomb.defuser = candidate;
            if let Some(slot) = candidate {
                pending.push(self.event(EventKind::DefuseStart, slot, NONE, 0, pos));
            }
        }
        if let Some(slot) = candidate {
            self.round.bomb.defuse_progress += 1;
            if self.round.bomb.defuse_progress == self.timings.defuse {
                self.round.bomb.state = BombState::Defused;
                self.reward(slot, self.params.economy.objective_reward);
                pending.push(self.event(EventKind::Defused, slot, NONE, 0, pos));
                return;
            }
        }
        if self.round.ticks_left == 0 {
            self.round.bomb.state = BombState::Exploded;
            pending.push(self.event(EventKind::Exploded, NONE, NONE, 0, pos));
            let (blast_radius, blast_damage) =
                (self.params.bomb.blast_radius, self.params.bomb.blast_damage);
            for i in 0..MAX_SLOTS {
                let Some(player) = self.players[i].as_mut().filter(|p| p.alive()) else {
                    continue;
                };
                let fraction = (1.0 - (player.position - pos).length() / blast_radius).max(0.0);
                combat::apply_damage(
                    player,
                    Damage {
                        hp: libm::roundf(blast_damage * fraction) as u16,
                        armor: 0,
                    },
                );
                if !player.alive() {
                    self.mark_dead(i);
                }
            }
        } else if (self.timings.bomb - self.round.ticks_left).is_multiple_of(self.timings.beep) {
            pending.push(self.event(EventKind::BombBeep, NONE, NONE, 0, pos));
        }
    }
}

impl World {
    fn change_phase(&mut self, phase: Phase, ticks: u16) {
        self.round.change_phase(phase, ticks);
        self.emit(
            EventKind::PhaseChange,
            NONE,
            NONE,
            phase as u8,
            self.map_center(),
        );
    }

    fn advance_round(&mut self) {
        match self.round.phase {
            Phase::Buy => {
                let mut humans = self
                    .players
                    .iter()
                    .flatten()
                    .filter(|p| p.kind == SlotKind::Human);
                let ready = humans.next().is_some_and(|p| p.ready) && humans.all(|p| p.ready);
                if self.round.ticks_left == 0 || ready {
                    let attackers: Vec<_> = self
                        .players
                        .iter()
                        .enumerate()
                        .filter_map(|(i, p)| {
                            p.as_ref()
                                .filter(|p| p.team == Team::Atk && p.alive())
                                .map(|_| i)
                        })
                        .collect();
                    if let Some(count) = u32::try_from(attackers.len())
                        .ok()
                        .filter(|&count| count > 0)
                    {
                        let roll =
                            Pcg32::new(hash32(self.seed, NONE, u32::from(self.round.number)))
                                .next_u32();
                        let carrier = attackers[(roll % count) as usize];
                        self.round.bomb.carrier = Some(carrier as u8);
                        self.round.bomb.position = self.players[carrier]
                            .as_ref()
                            .expect("attacker exists")
                            .position;
                    }
                    self.change_phase(Phase::Live, self.timings.live);
                }
            }
            Phase::Live if self.round.bomb.state == BombState::Planted => {
                self.change_phase(Phase::BombPlanted, self.timings.bomb);
            }
            Phase::Live | Phase::BombPlanted => {
                let mut alive = [0; 2];
                for p in self.players.iter().flatten().filter(|p| p.alive()) {
                    alive[p.team as usize] += 1;
                }
                if let Some((winner, reason)) = self.round.winner(alive) {
                    self.round.outcome = Some((winner, reason));
                    self.round.scores[winner as usize] += 1;
                    self.change_phase(Phase::RoundEnd, self.timings.round_end);
                    self.emit(
                        EventKind::RoundEnd,
                        NONE,
                        NONE,
                        reason as u8,
                        self.round.bomb.position,
                    );
                }
            }
            Phase::RoundEnd if self.round.ticks_left == 0 => {
                let (winner, _) = self.round.outcome.expect("ended round has a winner");
                let rewards = self.round.rewards(winner, &self.params.economy);
                for i in 0..MAX_SLOTS {
                    if let Some(p) = &self.players[i] {
                        self.reward(i as u8, rewards[p.team as usize]);
                    }
                }
                if self.round.scores[winner as usize] >= self.params.round.wins_required {
                    self.change_phase(Phase::MatchEnd, self.timings.match_end);
                } else {
                    let swap = self.round.number == self.params.round.side_swap_after;
                    self.round.number += 1;
                    self.begin_buy(swap, false);
                }
            }
            Phase::MatchEnd if self.round.ticks_left == 0 => {
                self.round = Round::new(self.timings.buy);
                self.begin_buy(false, true);
            }
            Phase::RoundEnd | Phase::MatchEnd => {}
        }
    }

    fn begin_buy(&mut self, swap: bool, new_match: bool) {
        if swap {
            self.round.scores.swap(0, 1);
            self.round.loss_streaks = [0; 2];
        }
        for i in 0..MAX_SLOTS {
            if let Some(previous) = self.players[i].take() {
                let team = if swap {
                    previous.team.other()
                } else {
                    previous.team
                };
                let mut player = self.spawn_state(
                    team,
                    previous.kind,
                    previous.difficulty,
                    previous.spawn_index,
                );
                if !new_match {
                    player.kills = previous.kills;
                    player.deaths = previous.deaths;
                    player.loadout.shot_counter = previous.loadout.shot_counter;
                    if !swap {
                        player.money = previous.money;
                        if previous.alive() {
                            player.armor = previous.armor;
                            player.loadout.active = previous.loadout.active;
                            player.loadout.primary = previous.loadout.primary;
                            player.loadout.primary_ammo = previous.loadout.primary_ammo;
                            player.loadout.pistol_ammo = previous.loadout.pistol_ammo;
                        }
                    }
                }
                self.players[i] = Some(player);
            }
            self.inputs[i].pending.clear();
            self.inputs[i].age = REPEAT_TICKS + 1;
        }
        self.history = History::default();
        self.bots = Default::default();
        self.bot_noises.clear();
        self.tactics.reset();
        self.map.set_shutter_state(ShutterState::default());
        self.round.outcome = None;
        self.round.bomb = Bomb {
            position: self.map_center(),
            ..Bomb::default()
        };
        self.change_phase(Phase::Buy, self.buy_duration());
        self.buy_start = Checkpoint {
            tick: self.tick_count,
            seed: self.seed,
            content_hash: self.content_hash,
            epoch: self.epoch,
            round_no: self.round.number,
            scores: self.round.scores,
            losses: self.round.loss_streaks,
            solo: self.solo,
            players: self
                .players
                .iter()
                .enumerate()
                .filter_map(|(i, p)| Some(Self::checkpoint_player(i as u8, p.as_ref()?)))
                .collect(),
        };
    }

    fn checkpoint_player(slot: u8, player: &PlayerState) -> CheckpointPlayer {
        let w = &player.loadout;
        CheckpointPlayer {
            slot,
            team: player.team,
            kind: player.kind,
            difficulty: player.difficulty,
            spawn_index: player.spawn_index,
            active: w.active,
            primary_id: w.primary.unwrap_or(NONE),
            armor: player.armor,
            money: player.money,
            primary: w.primary_ammo,
            pistol: w.pistol_ammo,
            kills: player.kills,
            deaths: player.deaths,
            shot_counter: w.shot_counter,
        }
    }

    fn update_checkpoint_slot(&mut self, slot: u8) {
        self.buy_start.players.retain(|p| p.slot != slot);
        if let Some(player) = &self.players[usize::from(slot)] {
            let saved = Self::checkpoint_player(slot, player);
            self.buy_start.players.push(saved);
            self.buy_start.players.sort_by_key(|p| p.slot);
        }
    }

    pub fn checkpoint(&self) -> Vec<u8> {
        self.buy_start.encode()
    }

    pub fn resume(&mut self, bytes: &[u8]) -> bool {
        let Some(checkpoint) = Checkpoint::decode(bytes) else {
            return false;
        };
        let round = &self.params.round;
        if checkpoint.content_hash != self.content_hash
            || checkpoint
                .scores
                .iter()
                .any(|&score| score >= round.wins_required)
            || checkpoint
                .losses
                .iter()
                .any(|&loss| loss >= checkpoint.round_no)
            || checkpoint.players.iter().any(|p| {
                let ammo_fits = |ammo: Ammo, id: u8| {
                    let w = &self.params.weapons[usize::from(id)];
                    ammo.mag <= w.magazine
                        && u16::from(ammo.mag) + u16::from(ammo.reserve)
                            <= u16::from(w.magazine) + u16::from(w.reserve)
                };
                p.spawn_index >= round.team_size
                    || p.money > self.params.economy.max_money
                    || !ammo_fits(p.pistol, weapon::PISTOL)
                    || (p.primary_id != NONE && !ammo_fits(p.primary, p.primary_id))
            })
        {
            return false;
        }
        self.players = std::array::from_fn(|_| None);
        self.tick_count = checkpoint.tick;
        self.seed = checkpoint.seed;
        self.epoch = checkpoint.epoch.wrapping_add(1);
        self.solo = checkpoint.solo;
        self.fast_forward = false;
        self.round = Round::new(self.timings.buy);
        self.round.number = checkpoint.round_no;
        self.round.scores = checkpoint.scores;
        self.round.loss_streaks = checkpoint.losses;
        self.round.ticks_left = self.buy_duration();
        self.round.bomb.position = self.map_center();
        for saved in &checkpoint.players {
            let mut p =
                self.spawn_state(saved.team, saved.kind, saved.difficulty, saved.spawn_index);
            p.armor = saved.armor;
            p.money = saved.money;
            p.kills = saved.kills;
            p.deaths = saved.deaths;
            p.loadout.active = saved.active;
            p.loadout.primary = (saved.primary_id != NONE).then_some(saved.primary_id);
            p.loadout.primary_ammo = saved.primary;
            p.loadout.pistol_ammo = saved.pistol;
            p.loadout.shot_counter = saved.shot_counter;
            self.players[usize::from(saved.slot)] = Some(p);
        }
        self.buy_start = Checkpoint {
            epoch: self.epoch,
            ..checkpoint
        };
        self.inputs = Default::default();
        self.commands.clear();
        self.bots = Default::default();
        self.bot_noises.clear();
        self.tactics.reset();
        self.map.set_shutter_state(ShutterState::default());
        self.events.clear();
        self.view_len = 0;
        self.history = History::default();
        self.record_poses();
        true
    }

    pub fn los(&self, from: Vec3, to: Vec3) -> bool {
        self.map.los(from, to)
    }

    /// Line of sight past walls and active veils. Bullets only need `los`.
    pub fn sight(&self, from: Vec3, to: Vec3) -> bool {
        self.los(from, to) && !self.tactics.obscured(from, to, self.tick_count)
    }

    pub fn state_hash(&self) -> u32 {
        // Hash ordered simulation state, including pending input and the rewind
        // history. Output buffers and event delivery have no effect on a tick.
        let commands: Vec<_> = self
            .commands
            .iter()
            .map(|&(slot, command)| match command {
                Command::Buy(id) => [slot, 1, id],
                Command::Ready => [slot, 2, 0],
                Command::AutoBuy => [slot, 3, 0],
            })
            .collect();
        let state = (
            self.tick_count,
            self.seed,
            self.epoch,
            self.solo,
            &self.round,
            &self.players,
            &self.inputs,
            &self.history,
            &commands,
            &self.bots,
            &self.bot_noises,
            &self.tactics,
            self.map.shutter_state(),
            self.fast_forward,
        );
        let bytes = serde_json::to_vec(&state).expect("simulation state serializes");
        fnv1a32_continue(
            fnv1a32_continue(self.content_hash, &bytes),
            &self.checkpoint(),
        )
    }

    pub fn snapshot(&self, local_slot: u8) -> Vec<u8> {
        if usize::from(local_slot) >= MAX_SLOTS {
            return Vec::new();
        }
        self.snapshot_data(local_slot, None).encode()
    }

    pub fn view(&mut self, local_slot: u8, alpha: f32) -> bool {
        if usize::from(local_slot) >= MAX_SLOTS || !alpha.is_finite() {
            return false;
        }
        let snapshot = self.snapshot_data(local_slot, Some(alpha.clamp(0.0, 1.0)));
        let Some(length) = snapshot.encode_into(&mut self.view_buffer) else {
            return false;
        };
        self.view_len = length;
        true
    }

    pub fn view_ptr(&self) -> *const u8 {
        self.view_buffer.as_ptr()
    }
    pub fn view_len(&self) -> usize {
        self.view_len
    }
    pub fn view_bytes(&self) -> &[u8] {
        &self.view_buffer[..self.view_len]
    }

    fn snapshot_data(&self, local_slot: u8, alpha: Option<f32>) -> Snapshot {
        let bomb = &self.round.bomb;
        let index = usize::from(local_slot);
        let local_player = self.players[index].as_ref();
        let (winner, reason) = self
            .round
            .outcome
            .map_or((0, 0), |(team, reason)| (team.winner_byte(), reason as u8));
        let progress =
            |current: u16, max: u16| (u32::from(current) * 255 / u32::from(max)).min(255) as u8;
        let mut flags = self.map.shutter_state().flags();
        if alpha.is_some() {
            flags |= wire::VIEW_FLAG;
        }
        if self.fast_forward {
            flags |= wire::FAST_FORWARD_FLAG;
        }
        let header = SnapshotHeader {
            flags,
            tick: self.tick_count,
            ack_seq: self.inputs[index].last.map_or(0, |cmd| cmd.seq),
            phase: self.round.phase as u8,
            round_no: self.round.number,
            score_atk: self.round.scores[0],
            score_def: self.round.scores[1],
            phase_ticks_left: self.round.ticks_left,
            bomb_state: bomb.state as u8,
            bomb_slot: bomb.carrier.unwrap_or(NONE),
            bomb_pos_cm: wire::to_cm(bomb.position),
            plant_progress: progress(bomb.plant_progress, self.timings.plant),
            defuse_progress: progress(bomb.defuse_progress, self.timings.defuse),
            winner,
            reason,
            local_slot,
            epoch: self.epoch,
        };
        let players = self
            .players
            .iter()
            .enumerate()
            .filter_map(|(i, p)| {
                let p = p.as_ref()?;
                let slot = i as u8;
                let flags = [
                    (p.alive(), wire::ALIVE),
                    (p.team == Team::Def, wire::DEF_TEAM),
                    (p.crouch_ticks > 0, wire::CROUCHED),
                    (p.grounded, wire::GROUNDED),
                    (p.loadout.reload_left > 0, wire::RELOADING),
                    (p.loadout.scoped, wire::SCOPED),
                    (p.kind == SlotKind::Bot, wire::BOT),
                    (bomb.carrier == Some(slot), wire::CARRIER),
                ]
                .into_iter()
                .filter_map(|(on, bit)| on.then_some(bit))
                .fold(0, |flags, bit| flags | bit);
                let position = alpha
                    .and_then(|alpha| {
                        self.history
                            .pose(self.tick_count.wrapping_sub(1), i)
                            .map(|last| last.position.lerp(p.position, alpha))
                    })
                    .unwrap_or(p.position);
                Some(SnapshotPlayer {
                    slot,
                    flags,
                    pos_cm: wire::to_cm(position),
                    yaw: p.yaw,
                    pitch: p.pitch,
                    hp: p.hp,
                    weapon_id: p.loadout.active,
                    shot_seq: p.loadout.shot_counter as u8,
                    kills: p.kills,
                    deaths: p.deaths,
                })
            })
            .collect();
        let local = local_player.map_or_else(
            || SnapshotLocal {
                position: self.map_center(),
                ..SnapshotLocal::default()
            },
            |p| {
                let w = &p.loadout;
                SnapshotLocal {
                    position: p.position,
                    velocity: p.velocity,
                    spray: w.spray,
                    money: p.money,
                    armor: p.armor,
                    crouch_ticks: p.crouch_ticks,
                    primary_id: w.primary.unwrap_or(NONE),
                    primary: w.primary_ammo,
                    pistol: w.pistol_ammo,
                    fire_cd: w.fire_cd,
                    reload_left: w.reload_left,
                    switch_left: w.switch_left,
                    shot_counter: w.shot_counter,
                    prev_buttons: p.prev_buttons,
                }
            },
        );
        let view = alpha.map(|_| self.view_extra(local_slot, local_player));
        Snapshot {
            header,
            players,
            local,
            view,
        }
    }

    fn view_extra(&self, slot: u8, local: Option<&PlayerState>) -> ViewExtra {
        let spectate = if local.is_some_and(PlayerState::alive) {
            NONE
        } else {
            let team = local.map(|p| p.team);
            let alive = self
                .players
                .iter()
                .enumerate()
                .filter_map(|(i, p)| Some((i, p.as_ref()?)))
                .filter(|(_, p)| p.alive());
            alive
                .clone()
                .find(|(_, p)| Some(p.team) == team)
                .or_else(|| alive.into_iter().next())
                .map_or(NONE, |(i, _)| i as u8)
        };
        let camera = if spectate == NONE {
            local
        } else {
            self.players[usize::from(spectate)].as_ref()
        };
        let (pitch, yaw, spread, eye, noise) =
            camera.map_or((0.0, 0.0, 0.0, self.params.movement.eye, 0), |p| {
                let w = &p.loadout;
                let config = &self.params.weapons[usize::from(w.active)];
                (
                    weapon::recoil_pitch(config, w.spray),
                    weapon::recoil_yaw(config, w.spray),
                    weapon::player_spread(p, &self.params),
                    p.eye_height(&self.params.movement),
                    p.last_noise_level,
                )
            });
        let interact = if self.can_plant(slot) {
            1
        } else if self.can_defuse(slot) {
            2
        } else if self.can_pick_up(slot) {
            3
        } else {
            0
        };
        ViewExtra {
            recoil_pitch: pitch,
            recoil_yaw: yaw,
            spread_rad: spread,
            eye_height: eye,
            noise_level: noise,
            interact,
            spectate_slot: spectate,
        }
    }
}
