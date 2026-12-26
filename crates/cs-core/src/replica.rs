use std::collections::VecDeque;

use crate::{
    combat::{self, Pose},
    map::Map,
    math::{fnv1a32_continue, Vec3},
    params::{Params, TickTimes},
    player::{self, InputCmd, PlayerState, SlotKind, USE},
    round::{BombState, Phase, Team},
    shutters::ShutterState,
    weapon::{self, Loadout, ShotIntent},
    wire::{self, EventKind, Snapshot, SnapshotLocal, ViewExtra, MAX_VIEW_LEN, NONE},
    world::{noise_level, World},
};

const INPUT_HISTORY: usize = 64;
const SNAPSHOT_HISTORY: usize = 8;
const INTERPOLATION_DELAY: u32 = 4;
const CORRECTION_TICKS: f32 = 6.4;
const SHOT_FX_LEN: usize = 5;

/// Own sound state after predicting one input. Snapshots do not carry it, so
/// reconciliation resumes from the record of the acknowledged input.
struct SoundRecord {
    seq: u32,
    level: u8,
    footstep_distance: f32,
    shot_counter: u16,
}

impl SoundRecord {
    fn new(seq: u32, player: &PlayerState) -> Self {
        Self {
            seq,
            level: player.last_noise_level,
            footstep_distance: player.footstep_distance,
            shot_counter: player.loadout.shot_counter,
        }
    }
}

pub struct Replica {
    params: Params,
    timings: TickTimes,
    map: Map,
    seed: u32,
    content_hash: u32,
    pending: VecDeque<InputCmd>,
    newest_input: Option<u32>,
    predicted_seq: Option<u32>,
    predicted: Option<PlayerState>,
    sounds: VecDeque<SoundRecord>,
    predicted_shots: Vec<f32>,
    previous_pos: Vec3,
    history: VecDeque<Snapshot>,
    ticks_since_snapshot: u32,
    offset: Vec3,
    correction_left: f32,
    view_buffer: [u8; MAX_VIEW_LEN],
    view_len: usize,
}

impl Replica {
    pub fn new(params_json: &str, map_json: &str, seed: u32) -> Result<Self, String> {
        let world = World::new(params_json, map_json, seed)?;
        let content_hash = world.content_hash();
        Ok(Self {
            timings: world.params.ticks(),
            params: world.params,
            map: world.map,
            seed,
            content_hash,
            pending: VecDeque::with_capacity(INPUT_HISTORY),
            newest_input: None,
            predicted_seq: None,
            predicted: None,
            sounds: VecDeque::with_capacity(INPUT_HISTORY),
            predicted_shots: Vec::new(),
            previous_pos: Vec3::ZERO,
            history: VecDeque::with_capacity(SNAPSHOT_HISTORY),
            ticks_since_snapshot: 0,
            offset: Vec3::ZERO,
            correction_left: 0.0,
            view_buffer: [0; MAX_VIEW_LEN],
            view_len: 0,
        })
    }

    pub fn local_input(&mut self, bytes: &[u8]) -> Vec<u8> {
        let Some(cmd) = InputCmd::decode(bytes) else {
            return Vec::new();
        };
        if self.newest_input.is_some_and(|seq| !newer(cmd.seq, seq)) {
            return Vec::new();
        }
        self.newest_input = Some(cmd.seq);
        if self.pending.len() == INPUT_HISTORY {
            self.pending.pop_front();
        }
        self.pending.push_back(cmd);
        let mut recent = [cmd; 3];
        let count = self.pending.len().min(recent.len());
        for (out, input) in recent[..count]
            .iter_mut()
            .rev()
            .zip(self.pending.iter().rev())
        {
            *out = *input;
        }
        wire::encode_input_packet(&recent[..count]).unwrap_or_default()
    }

    pub fn apply_snapshot(&mut self, bytes: &[u8]) -> bool {
        let Some(snapshot) = Snapshot::decode_for_map(bytes, &self.map) else {
            return false;
        };
        let header = snapshot.header;
        let previous = self.history.back();
        if snapshot.view.is_some()
            || header.flags & wire::FAST_FORWARD_FLAG != 0
            || previous.is_some_and(|last| {
                header.epoch != last.header.epoch
                    || header.local_slot != last.header.local_slot
                    || !newer(header.tick, last.header.tick)
            })
        {
            return false;
        }
        let Some(mut player) = self.restore_player(&snapshot) else {
            return false;
        };
        let Some(shutters) = ShutterState::from_flags(header.flags) else {
            return false;
        };
        let hard_reset = previous.is_none_or(|last| {
            (
                header.round_no,
                header.phase == Phase::Buy as u8,
                player.alive(),
            ) != (
                last.header.round_no,
                last.header.phase == Phase::Buy as u8,
                self.predicted.as_ref().is_some_and(PlayerState::alive),
            )
        });
        // Before replaying inputs: defusing depends on the line of sight.
        self.map.set_shutter_state(shutters);
        if !hard_reset {
            self.restore_sound(&mut player, &snapshot);
        }
        self.pending.retain(|cmd| newer(cmd.seq, header.ack_seq));
        self.sounds.clear();
        self.sounds
            .push_back(SoundRecord::new(header.ack_seq, &player));
        for &cmd in &self.pending {
            let _ = self.step_player(&mut player, cmd, &snapshot);
            self.sounds.push_back(SoundRecord::new(cmd.seq, &player));
        }

        let correction = self
            .predicted
            .as_ref()
            .map_or(Vec3::ZERO, |old| old.position - player.position);
        let error = correction.length();
        if hard_reset || error >= 2.0 {
            self.correction_left = 0.0;
        } else if error >= 0.02 {
            self.offset = self.offset * (self.correction_left / CORRECTION_TICKS) + correction;
            self.correction_left = CORRECTION_TICKS;
        }
        self.previous_pos = player.position;
        self.predicted = Some(player);
        self.predicted_seq = self.newest_input;
        self.ticks_since_snapshot = 0;
        if hard_reset {
            self.history.clear();
            self.predicted_shots.clear();
        } else if self.history.len() == SNAPSHOT_HISTORY {
            self.history.pop_front();
        }
        self.history.push_back(snapshot);
        true
    }

    fn restore_player(&self, snapshot: &Snapshot) -> Option<PlayerState> {
        let p = snapshot
            .players
            .iter()
            .find(|p| p.slot == snapshot.header.local_slot)?;
        let l = snapshot.local;
        let weapon = &self.params.weapons[usize::from(p.weapon_id)];
        if l.crouch_ticks > self.params.movement.crouch_ticks
            || l.money > self.params.economy.max_money
            || l.velocity.length() > 1024.0
            || (p.weapon_id >= 2 && p.weapon_id != l.primary_id)
        {
            return None;
        }
        Some(PlayerState {
            position: l.position,
            velocity: l.velocity,
            yaw: p.yaw,
            pitch: p.pitch,
            hp: p.hp,
            armor: l.armor,
            money: l.money,
            grounded: p.flags & wire::GROUNDED != 0,
            crouch_ticks: l.crouch_ticks,
            prev_buttons: l.prev_buttons,
            team: if p.flags & wire::DEF_TEAM != 0 {
                Team::Def
            } else {
                Team::Atk
            },
            kind: SlotKind::Human,
            difficulty: 0,
            spawn_index: 0,
            loadout: Loadout {
                active: p.weapon_id,
                primary: (l.primary_id != NONE).then_some(l.primary_id),
                primary_ammo: l.primary,
                pistol_ammo: l.pistol,
                fire_cd: l.fire_cd,
                reload_left: l.reload_left,
                switch_left: l.switch_left,
                shot_counter: l.shot_counter,
                since_shot: u16::from(weapon.fire_interval_ticks.saturating_sub(l.fire_cd)),
                spray: l.spray,
                scoped: p.flags & wire::SCOPED != 0,
                scope_after_bolt: false,
            },
            kills: p.kills,
            deaths: p.deaths,
            footstep_distance: 0.0,
            last_noise_level: 0,
            ready: false,
        })
    }

    /// Resumes the predicted noise at the acknowledged input, corrected by what
    /// the snapshot proves about shots and the plant.
    fn restore_sound(&self, player: &mut PlayerState, snapshot: &Snapshot) {
        let header = snapshot.header;
        if let Some(sound) = self
            .sounds
            .iter()
            .rev()
            .find(|sound| !newer(sound.seq, header.ack_seq))
        {
            player.footstep_distance = sound.footstep_distance;
            let missed = player.loadout.shot_counter.wrapping_sub(sound.shot_counter) as i16;
            player.last_noise_level = match missed {
                0 => sound.level,
                1.. => sound.level.max(noise_level(
                    &self.params,
                    EventKind::Shot,
                    player.loadout.active,
                )),
                // The host never fired the predicted shot.
                _ => 0,
            };
        }
        let planted = BombState::Planted as u8;
        if header.bomb_state == planted
            && self.history.back().is_some_and(|last| {
                last.header.bomb_state != planted && last.header.bomb_slot == header.local_slot
            })
        {
            let age = self.timings.bomb.saturating_sub(header.phase_ticks_left);
            player.last_noise_level =
                noise_level(&self.params, EventKind::Planted, 0).saturating_sub(age.min(255) as u8);
        }
    }

    fn interact(&self, player: &PlayerState, snapshot: &Snapshot) -> u8 {
        if !player.alive() {
            return 0;
        }
        let h = snapshot.header;
        let bomb = wire::from_cm(h.bomb_pos_cm);
        if h.phase == Phase::Live as u8 && player.team == Team::Atk {
            if h.bomb_state == BombState::Carried as u8
                && h.bomb_slot == h.local_slot
                && player.grounded
                && self.map.site_at(player.position).is_some()
            {
                return 1;
            }
            if h.bomb_state == BombState::Dropped as u8
                && (player.position - bomb).length() <= self.params.bomb.pickup_radius
            {
                return 3;
            }
        }
        if h.phase == Phase::BombPlanted as u8
            && player.team == Team::Def
            && (player.position - bomb).length() <= self.params.bomb.defuse_radius
            && self.map.los(
                player.eye(&self.params.movement),
                bomb + Vec3::new(0.0, 0.10, 0.0),
            )
        {
            return 2;
        }
        0
    }

    fn step_player(
        &self,
        player: &mut PlayerState,
        cmd: InputCmd,
        snapshot: &Snapshot,
    ) -> Option<ShotIntent> {
        if !player.alive() {
            return None;
        }
        let fighting = matches!(snapshot.header.phase, 1 | 2);
        let eligible = matches!(self.interact(player, snapshot), 1 | 2);
        let interacting = cmd.down(USE) && eligible;
        let continuing = player.prev_buttons & USE != 0 && eligible;
        let speed = player.loadout.max_speed(&self.params);
        let steps = player::step(
            player,
            cmd,
            &self.map,
            &self.params.movement,
            speed,
            !fighting || interacting,
        );
        let actions = weapon::step(
            player,
            cmd,
            &self.params,
            &self.timings,
            self.seed,
            snapshot.header.local_slot,
            fighting && !interacting,
        );
        player.prev_buttons = cmd.buttons;

        // Mirrors the events World publishes for this player.
        let noise = &self.params.noise;
        let footsteps = player::footsteps(player, cmd, steps.distance, speed, noise);
        let starting =
            !continuing && cmd.down(USE) && matches!(self.interact(player, snapshot), 1 | 2);
        player.last_noise_level = [
            (footsteps > 0, EventKind::Footstep, 0),
            (steps.land_speed > noise.land_min_speed, EventKind::Land, 0),
            (actions.reload_started, EventKind::ReloadStart, 0),
            // Planting and defusing carry equally far.
            (starting, EventKind::PlantStart, 0),
            (
                actions.shot.is_some(),
                EventKind::Shot,
                player.loadout.active,
            ),
        ]
        .into_iter()
        .filter(|&(happened, ..)| happened)
        .map(|(_, kind, arg)| noise_level(&self.params, kind, arg))
        .fold(player.last_noise_level.saturating_sub(1), u8::max);
        actions.shot
    }

    // Each record is the shot counter, weapon id and XYZ endpoint.
    pub fn take_predicted_shots(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.predicted_shots)
    }

    fn predict_shot_endpoint(&self, shot: ShotIntent, team: Team, snapshot: &Snapshot) -> Vec3 {
        let frame = self
            .history
            .iter()
            .rev()
            .find(|frame| !newer(frame.header.tick, shot.view_tick))
            .or_else(|| self.history.front())
            .unwrap_or(snapshot);
        let targets = frame
            .players
            .iter()
            .filter(|p| p.flags & wire::ALIVE != 0)
            .map(|p| {
                let team = if p.flags & wire::DEF_TEAM != 0 {
                    Team::Def
                } else {
                    Team::Atk
                };
                let height = if p.flags & wire::CROUCHED != 0 {
                    self.params.movement.crouch_height
                } else {
                    self.params.movement.height
                };
                (
                    p.slot,
                    team,
                    Pose {
                        position: wire::from_cm(p.pos_cm),
                        height,
                    },
                )
            });
        combat::trace(
            &self.map,
            shot,
            &self.params.weapons[usize::from(shot.weapon)],
            &self.params.combat,
            team,
            targets,
        )
        .impact
    }

    pub fn tick(&mut self) {
        self.ticks_since_snapshot = self.ticks_since_snapshot.saturating_add(1);
        self.correction_left = (self.correction_left - 1.0).max(0.0);
        let (Some(snapshot), Some(mut player)) = (self.history.back(), self.predicted.take())
        else {
            return;
        };
        self.previous_pos = player.position;
        if let Some(&cmd) = self
            .pending
            .iter()
            .find(|cmd| self.predicted_seq.is_none_or(|seq| newer(cmd.seq, seq)))
        {
            if let Some(shot) = self
                .step_player(&mut player, cmd, snapshot)
                .filter(|s| s.weapon != weapon::BLADE)
            {
                let endpoint = self.predict_shot_endpoint(shot, player.team, snapshot);
                if self.predicted_shots.len() == INPUT_HISTORY * SHOT_FX_LEN {
                    self.predicted_shots.drain(..SHOT_FX_LEN);
                }
                self.predicted_shots.extend_from_slice(&[
                    f32::from(player.loadout.shot_counter),
                    f32::from(shot.weapon),
                    endpoint.x,
                    endpoint.y,
                    endpoint.z,
                ]);
            }
            self.predicted_seq = Some(cmd.seq);
            if self.sounds.len() == INPUT_HISTORY {
                self.sounds.pop_front();
            }
            self.sounds.push_back(SoundRecord::new(cmd.seq, &player));
        }
        self.predicted = Some(player);
    }

    pub fn view_tick(&self) -> u32 {
        self.history.back().map_or(0, |snapshot| {
            snapshot
                .header
                .tick
                .saturating_add(self.ticks_since_snapshot)
                .saturating_sub(INTERPOLATION_DELAY)
                .min(snapshot.header.tick)
        })
    }

    fn interpolate(&self, snapshot: &mut Snapshot, alpha: f32) {
        let newest_tick = snapshot.header.tick;
        let delay = INTERPOLATION_DELAY as f32 - self.ticks_since_snapshot as f32 - alpha;
        // Relative tick differences avoid loss of precision for long matches.
        let age = |s: &Snapshot| newest_tick.wrapping_sub(s.header.tick) as f32;
        let mut frames = self.history.iter().rev();
        let mut right = self.history.back().expect("view has a snapshot");
        let left = frames
            .find(|frame| {
                if age(frame) >= delay {
                    true
                } else {
                    right = frame;
                    false
                }
            })
            .or(self.history.front())
            .expect("view has a snapshot");
        let span = age(left) - age(right);
        let blend = if span > 0.0 {
            ((age(left) - delay) / span).clamp(0.0, 1.0)
        } else {
            0.0
        };
        for player in &mut snapshot.players {
            if player.slot == snapshot.header.local_slot {
                continue;
            }
            let Some(a) = left.players.iter().find(|p| p.slot == player.slot) else {
                continue;
            };
            let b = right
                .players
                .iter()
                .find(|p| p.slot == player.slot)
                .unwrap_or(a);
            player.pos_cm =
                wire::to_cm(wire::from_cm(a.pos_cm).lerp(wire::from_cm(b.pos_cm), blend));
            let yaw_delta = b.yaw.wrapping_sub(a.yaw) as i16;
            player.yaw = a
                .yaw
                .wrapping_add((f32::from(yaw_delta) * blend) as i16 as u16);
            player.pitch =
                (f32::from(a.pitch) + (f32::from(b.pitch) - f32::from(a.pitch)) * blend) as i16;
        }
    }

    pub fn view(&mut self, slot: u8, alpha: f32) {
        let (Some(mut snapshot), Some(player)) =
            (self.history.back().cloned(), self.predicted.as_ref())
        else {
            return;
        };
        if slot != snapshot.header.local_slot || !alpha.is_finite() {
            return;
        }
        let alpha = alpha.clamp(0.0, 1.0);
        self.interpolate(&mut snapshot, alpha);
        let correction = self.offset * ((self.correction_left - alpha).max(0.0) / CORRECTION_TICKS);
        let position = self.previous_pos.lerp(player.position, alpha) + correction;
        let w = &player.loadout;
        let local = snapshot
            .players
            .iter_mut()
            .find(|p| p.slot == slot)
            .expect("validated local slot");
        local.pos_cm = wire::to_cm(position);
        local.yaw = player.yaw;
        local.pitch = player.pitch;
        local.weapon_id = w.active;
        local.shot_seq = w.shot_counter as u8;
        local.flags &= !(wire::CROUCHED | wire::GROUNDED | wire::RELOADING | wire::SCOPED);
        local.flags |= (u8::from(player.crouch_ticks > 0) * wire::CROUCHED)
            | (u8::from(player.grounded) * wire::GROUNDED)
            | (u8::from(w.reload_left > 0) * wire::RELOADING)
            | (u8::from(w.scoped) * wire::SCOPED);
        snapshot.local = SnapshotLocal {
            position,
            velocity: player.velocity,
            spray: w.spray,
            money: player.money,
            armor: player.armor,
            crouch_ticks: player.crouch_ticks,
            primary_id: w.primary.unwrap_or(NONE),
            primary: w.primary_ammo,
            pistol: w.pistol_ammo,
            fire_cd: w.fire_cd,
            reload_left: w.reload_left,
            switch_left: w.switch_left,
            shot_counter: w.shot_counter,
            prev_buttons: player.prev_buttons,
        };
        let spectate = (!player.alive())
            .then(|| {
                snapshot
                    .players
                    .iter()
                    .filter(|p| p.flags & wire::ALIVE != 0)
                    .min_by_key(|p| {
                        (
                            (p.flags & wire::DEF_TEAM != 0) != (player.team == Team::Def),
                            p.slot,
                        )
                    })
            })
            .flatten();
        let m = &self.params.movement;
        let config = &self.params.weapons[usize::from(w.active)];
        snapshot.view = Some(ViewExtra {
            recoil_pitch: weapon::recoil_pitch(config, w.spray),
            recoil_yaw: weapon::recoil_yaw(config, w.spray),
            spread_rad: weapon::player_spread(player, &self.params),
            eye_height: spectate.map_or_else(
                || player.eye_height(m),
                |p| {
                    if p.flags & wire::CROUCHED != 0 {
                        m.crouch_eye
                    } else {
                        m.eye
                    }
                },
            ),
            noise_level: if player.alive() {
                player.last_noise_level
            } else {
                0
            },
            interact: self.interact(player, &snapshot),
            spectate_slot: spectate.map_or(NONE, |p| p.slot),
        });
        snapshot.header.flags |= wire::VIEW_FLAG;
        if let Some(len) = snapshot.encode_into(&mut self.view_buffer) {
            self.view_len = len;
        }
    }

    pub fn content_hash(&self) -> u32 {
        self.content_hash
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

    pub fn los(&self, from: Vec3, to: Vec3) -> bool {
        self.map.los(from, to)
    }

    pub fn state_hash(&self) -> u32 {
        let mut hash = self.history.back().map_or(self.content_hash, |s| {
            fnv1a32_continue(self.content_hash, &s.encode())
        });
        if let Some(player) = &self.predicted {
            let bytes = serde_json::to_vec(player).expect("finite prediction state");
            hash = fnv1a32_continue(hash, &bytes);
        }
        for cmd in &self.pending {
            hash = fnv1a32_continue(hash, &cmd.encode());
        }
        hash
    }
}

fn newer(current: u32, previous: u32) -> bool {
    (1..=i32::MAX as u32).contains(&current.wrapping_sub(previous))
}
