use serde_json::json;

use crate::{
    combat::MAX_SLOTS,
    map::Map,
    math::{fnv1a32, Vec3},
    player::{InputCmd, SlotKind, BUTTON_MASK},
    round::Team,
    shutters::ShutterState,
    weapon::Ammo,
};

pub const PROTO: u8 = 1;
pub const INPUT_TYPE: u8 = 1;
pub const SNAPSHOT_TYPE: u8 = 2;
pub const EVENTS_TYPE: u8 = 3;
pub const COMMAND_TYPE: u8 = 4;
pub const CHECKPOINT_TYPE: u8 = 5;
pub const INPUT_LEN: usize = 16;
pub const HEADER_LEN: usize = 32;
pub const PLAYER_LEN: usize = 18;
pub const LOCAL_LEN: usize = 44;
pub const VIEW_EXTRA_LEN: usize = 20;
pub const EVENT_LEN: usize = 12;
pub const MAX_SNAPSHOT_LEN: usize = HEADER_LEN + MAX_SLOTS * PLAYER_LEN + LOCAL_LEN;
pub const MAX_VIEW_LEN: usize = MAX_SNAPSHOT_LEN + VIEW_EXTRA_LEN;
pub const NONE: u8 = u8::MAX;
pub const VIEW_FLAG: u8 = 1;
pub const FAST_FORWARD_FLAG: u8 = 2;
/// Two bits per shutter in map order; see `ShutterState`.
pub const SHUTTER_MASK: u8 = 60;
pub const ALIVE: u8 = 1;
pub const DEF_TEAM: u8 = 1 << 1;
pub const CROUCHED: u8 = 1 << 2;
pub const GROUNDED: u8 = 1 << 3;
pub const RELOADING: u8 = 1 << 4;
pub const SCOPED: u8 = 1 << 5;
pub const BOT: u8 = 1 << 6;
pub const CARRIER: u8 = 1 << 7;

fn read<const N: usize>(bytes: &[u8], offset: usize) -> Option<[u8; N]> {
    bytes.get(offset..offset.checked_add(N)?)?.try_into().ok()
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_le_bytes(read(b, i)?))
}
fn i16_at(b: &[u8], i: usize) -> Option<i16> {
    Some(i16::from_le_bytes(read(b, i)?))
}
fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(read(b, i)?))
}
fn f32_at(b: &[u8], i: usize) -> Option<f32> {
    Some(f32::from_le_bytes(read(b, i)?))
}

fn write(b: &mut [u8], i: usize, value: &[u8]) {
    b[i..i + value.len()].copy_from_slice(value);
}

fn cm_at(b: &[u8], i: usize) -> Option<[i16; 3]> {
    Some([i16_at(b, i)?, i16_at(b, i + 2)?, i16_at(b, i + 4)?])
}

fn write_cm(b: &mut [u8], i: usize, xyz: [i16; 3]) {
    for (axis, value) in xyz.into_iter().enumerate() {
        write(b, i + 2 * axis, &value.to_le_bytes());
    }
}

pub fn to_cm(v: Vec3) -> [i16; 3] {
    <[f32; 3]>::from(v).map(|value| libm::roundf(value * 100.0) as i16)
}

pub fn from_cm(v: [i16; 3]) -> Vec3 {
    v.map(|axis| f32::from(axis) / 100.0).into()
}

fn vec_at(b: &[u8], i: usize) -> Option<Vec3> {
    Some(Vec3::new(
        f32_at(b, i)?,
        f32_at(b, i + 4)?,
        f32_at(b, i + 8)?,
    ))
}

fn write_vec(b: &mut [u8], i: usize, v: Vec3) {
    for (axis, value) in <[f32; 3]>::from(v).into_iter().enumerate() {
        write(b, i + 4 * axis, &value.to_le_bytes());
    }
}

fn valid_slot(slot: u8) -> bool {
    usize::from(slot) < MAX_SLOTS
}
fn optional_slot(slot: u8) -> bool {
    slot == NONE || valid_slot(slot)
}
fn primary_id(id: u8) -> bool {
    id == NONE || (2..=4).contains(&id)
}

impl InputCmd {
    pub fn encode(self) -> [u8; INPUT_LEN] {
        let mut bytes = [0; INPUT_LEN];
        write(&mut bytes, 0, &self.seq.to_le_bytes());
        write(&mut bytes, 4, &self.buttons.to_le_bytes());
        write(&mut bytes, 6, &self.yaw.to_le_bytes());
        write(&mut bytes, 8, &self.pitch.to_le_bytes());
        bytes[10] = self.weapon_sel;
        write(&mut bytes, 12, &self.view_tick.to_le_bytes());
        bytes
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let b: &[u8; INPUT_LEN] = bytes.try_into().ok()?;
        let cmd = Self {
            seq: u32_at(b, 0)?,
            buttons: u16_at(b, 4)?,
            yaw: u16_at(b, 6)?,
            pitch: i16_at(b, 8)?,
            weapon_sel: b[10],
            view_tick: u32_at(b, 12)?,
        };
        (b[11] == 0 && cmd.valid()).then_some(cmd)
    }

    pub fn valid(self) -> bool {
        self.weapon_sel <= 3 && self.pitch != i16::MIN && self.buttons & !BUTTON_MASK == 0
    }
}

pub fn encode_input_packet(commands: &[InputCmd]) -> Option<Vec<u8>> {
    if !(1..=3).contains(&commands.len()) || !commands.iter().all(|cmd| cmd.valid()) {
        return None;
    }
    let mut bytes = vec![INPUT_TYPE, PROTO, commands.len() as u8, 0];
    for cmd in commands {
        bytes.extend_from_slice(&cmd.encode());
    }
    Some(bytes)
}

pub fn decode_input_packet(bytes: &[u8]) -> Option<Vec<InputCmd>> {
    let [kind, proto, count, reserved] = read(bytes, 0)?;
    if kind != INPUT_TYPE
        || proto != PROTO
        || reserved != 0
        || !(1..=3).contains(&count)
        || bytes.len() != 4 + INPUT_LEN * usize::from(count)
    {
        return None;
    }
    bytes[4..]
        .as_chunks::<INPUT_LEN>()
        .0
        .iter()
        .map(|bytes| InputCmd::decode(bytes))
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    Buy(u8),
    Ready,
    AutoBuy,
}

impl Command {
    pub fn decode(kind: u8, arg: u8) -> Option<Self> {
        match (kind, arg) {
            (1, 2..=4 | 10) => Some(Self::Buy(arg)),
            (2, 0) => Some(Self::Ready),
            (3, 0) => Some(Self::AutoBuy),
            _ => None,
        }
    }

    pub fn decode_packet(bytes: &[u8]) -> Option<Self> {
        match *bytes {
            [COMMAND_TYPE, PROTO, kind, arg] => Self::decode(kind, arg),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SnapshotHeader {
    pub flags: u8,
    pub tick: u32,
    pub ack_seq: u32,
    pub phase: u8,
    pub round_no: u8,
    pub score_atk: u8,
    pub score_def: u8,
    pub phase_ticks_left: u16,
    pub bomb_state: u8,
    pub bomb_slot: u8,
    pub bomb_pos_cm: [i16; 3],
    pub plant_progress: u8,
    pub defuse_progress: u8,
    pub winner: u8,
    pub reason: u8,
    pub local_slot: u8,
    pub epoch: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SnapshotPlayer {
    pub slot: u8,
    pub flags: u8,
    pub pos_cm: [i16; 3],
    pub yaw: u16,
    pub pitch: i16,
    pub hp: u8,
    pub weapon_id: u8,
    pub shot_seq: u8,
    pub kills: u8,
    pub deaths: u8,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapshotLocal {
    pub position: Vec3,
    pub velocity: Vec3,
    pub spray: f32,
    pub money: u16,
    pub armor: u8,
    pub crouch_ticks: u8,
    pub primary_id: u8,
    pub primary: Ammo,
    pub pistol: Ammo,
    pub fire_cd: u8,
    pub reload_left: u8,
    pub switch_left: u8,
    pub shot_counter: u16,
    pub prev_buttons: u16,
}

impl Default for SnapshotLocal {
    fn default() -> Self {
        Self {
            position: Vec3::ZERO,
            velocity: Vec3::ZERO,
            spray: 0.0,
            money: 0,
            armor: 0,
            crouch_ticks: 0,
            primary_id: NONE,
            primary: Ammo::default(),
            pistol: Ammo::default(),
            fire_cd: 0,
            reload_left: 0,
            switch_left: 0,
            shot_counter: 0,
            prev_buttons: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ViewExtra {
    pub recoil_pitch: f32,
    pub recoil_yaw: f32,
    pub spread_rad: f32,
    pub eye_height: f32,
    pub noise_level: u8,
    pub interact: u8,
    pub spectate_slot: u8,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub header: SnapshotHeader,
    pub players: Vec<SnapshotPlayer>,
    pub local: SnapshotLocal,
    pub view: Option<ViewExtra>,
}

impl Snapshot {
    pub fn encoded_len(&self) -> usize {
        HEADER_LEN
            + PLAYER_LEN * self.players.len()
            + LOCAL_LEN
            + self.view.map_or(0, |_| VIEW_EXTRA_LEN)
    }

    pub fn encode(&self) -> Vec<u8> {
        if self.players.len() > MAX_SLOTS {
            return Vec::new();
        }
        let mut bytes = vec![0; self.encoded_len()];
        self.encode_into(&mut bytes)
            .map_or_else(Vec::new, |_| bytes)
    }

    pub fn encode_into(&self, out: &mut [u8]) -> Option<usize> {
        if self.players.len() > MAX_SLOTS
            || (self.header.flags & VIEW_FLAG != 0) != self.view.is_some()
        {
            return None;
        }
        let len = self.encoded_len();
        let b = out.get_mut(..len)?;
        let h = self.header;
        write(
            b,
            0,
            &[SNAPSHOT_TYPE, PROTO, h.flags, self.players.len() as u8],
        );
        write(b, 4, &h.tick.to_le_bytes());
        write(b, 8, &h.ack_seq.to_le_bytes());
        write(b, 12, &[h.phase, h.round_no, h.score_atk, h.score_def]);
        write(b, 16, &h.phase_ticks_left.to_le_bytes());
        write(b, 18, &[h.bomb_state, h.bomb_slot]);
        write_cm(b, 20, h.bomb_pos_cm);
        write(
            b,
            26,
            &[
                h.plant_progress,
                h.defuse_progress,
                h.winner,
                h.reason,
                h.local_slot,
                h.epoch,
            ],
        );
        for (i, p) in self.players.iter().enumerate() {
            let b = &mut b[HEADER_LEN + i * PLAYER_LEN..][..PLAYER_LEN];
            write(b, 0, &[p.slot, p.flags]);
            write_cm(b, 2, p.pos_cm);
            write(b, 8, &p.yaw.to_le_bytes());
            write(b, 10, &p.pitch.to_le_bytes());
            write(
                b,
                12,
                &[p.hp, p.weapon_id, p.shot_seq, p.kills, p.deaths, 0],
            );
        }
        let l = self.local;
        let b = &mut b[HEADER_LEN + self.players.len() * PLAYER_LEN..];
        write_vec(b, 0, l.position);
        write_vec(b, 12, l.velocity);
        write(b, 24, &l.spray.to_le_bytes());
        write(b, 28, &l.money.to_le_bytes());
        write(
            b,
            30,
            &[
                l.armor,
                l.crouch_ticks,
                l.primary_id,
                l.primary.mag,
                l.primary.reserve,
                l.pistol.mag,
                l.pistol.reserve,
                l.fire_cd,
                l.reload_left,
                l.switch_left,
            ],
        );
        write(b, 40, &l.shot_counter.to_le_bytes());
        write(b, 42, &l.prev_buttons.to_le_bytes());
        if let Some(v) = self.view {
            let b = &mut b[LOCAL_LEN..];
            for (i, value) in [v.recoil_pitch, v.recoil_yaw, v.spread_rad, v.eye_height]
                .into_iter()
                .enumerate()
            {
                write(b, i * 4, &value.to_le_bytes());
            }
            write(b, 16, &[v.noise_level, v.interact, v.spectate_slot, 0]);
        }
        Some(len)
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let h = bytes.get(..HEADER_LEN)?;
        let has_view = h[2] & VIEW_FLAG != 0;
        let count = usize::from(h[3]);
        let extra = if has_view { VIEW_EXTRA_LEN } else { 0 };
        if h[0] != SNAPSHOT_TYPE
            || h[1] != PROTO
            || h[2] & !(VIEW_FLAG | FAST_FORWARD_FLAG | SHUTTER_MASK) != 0
            || ShutterState::from_flags(h[2]).is_none()
            || (h[12] == 0 && h[2] & SHUTTER_MASK != 0)
            || count > MAX_SLOTS
            || bytes.len() != HEADER_LEN + count * PLAYER_LEN + LOCAL_LEN + extra
            || h[12] > 4
            || h[13] == 0
            || h[18] > 4
            || !optional_slot(h[19])
            || (h[18] != 0 && h[19] != NONE)
            || h[28] > 2
            || h[29] > 4
            || (h[28] == 0) != (h[29] == 0)
            || (h[12] < 3) != (h[28] == 0)
            || (h[12] == 0 && (h[18] != 0 || h[19] != NONE))
            || (h[12] == 1 && h[18] > 1)
            || (h[12] == 2 && h[18] != 2)
            || !valid_slot(h[30])
        {
            return None;
        }
        let header = SnapshotHeader {
            flags: h[2],
            tick: u32_at(h, 4)?,
            ack_seq: u32_at(h, 8)?,
            phase: h[12],
            round_no: h[13],
            score_atk: h[14],
            score_def: h[15],
            phase_ticks_left: u16_at(h, 16)?,
            bomb_state: h[18],
            bomb_slot: h[19],
            bomb_pos_cm: cm_at(h, 20)?,
            plant_progress: h[26],
            defuse_progress: h[27],
            winner: h[28],
            reason: h[29],
            local_slot: h[30],
            epoch: h[31],
        };
        let mut players = Vec::with_capacity(count);
        let mut seen = [false; MAX_SLOTS];
        for i in 0..count {
            let b = &bytes[HEADER_LEN + i * PLAYER_LEN..][..PLAYER_LEN];
            let slot = seen.get_mut(usize::from(b[0]))?;
            if *slot || b[17] != 0 || b[12] > 100 || (b[1] & ALIVE != 0) != (b[12] > 0) || b[13] > 4
            {
                return None;
            }
            *slot = true;
            let pitch = i16_at(b, 10)?;
            if pitch == i16::MIN {
                return None;
            }
            players.push(SnapshotPlayer {
                slot: b[0],
                flags: b[1],
                pos_cm: cm_at(b, 2)?,
                yaw: u16_at(b, 8)?,
                pitch,
                hp: b[12],
                weapon_id: b[13],
                shot_seq: b[14],
                kills: b[15],
                deaths: b[16],
            });
        }
        let b = &bytes[HEADER_LEN + count * PLAYER_LEN..];
        let local = SnapshotLocal {
            position: vec_at(b, 0)?,
            velocity: vec_at(b, 12)?,
            spray: f32_at(b, 24)?,
            money: u16_at(b, 28)?,
            armor: b[30],
            crouch_ticks: b[31],
            primary_id: b[32],
            primary: Ammo {
                mag: b[33],
                reserve: b[34],
            },
            pistol: Ammo {
                mag: b[35],
                reserve: b[36],
            },
            fire_cd: b[37],
            reload_left: b[38],
            switch_left: b[39],
            shot_counter: u16_at(b, 40)?,
            prev_buttons: u16_at(b, 42)?,
        };
        if !local.position.finite()
            || !local.velocity.finite()
            || !local.spray.is_finite()
            || local.spray < 0.0
            || local.money > 9000
            || local.armor > 100
            || !primary_id(local.primary_id)
            || local.prev_buttons & !BUTTON_MASK != 0
            || (local.primary_id == NONE && local.primary != Ammo::default())
        {
            return None;
        }
        let view = if has_view {
            let b = &b[LOCAL_LEN..];
            let extra = ViewExtra {
                recoil_pitch: f32_at(b, 0)?,
                recoil_yaw: f32_at(b, 4)?,
                spread_rad: f32_at(b, 8)?,
                eye_height: f32_at(b, 12)?,
                noise_level: b[16],
                interact: b[17],
                spectate_slot: b[18],
            };
            if ![
                extra.recoil_pitch,
                extra.recoil_yaw,
                extra.spread_rad,
                extra.eye_height,
            ]
            .into_iter()
            .all(f32::is_finite)
                || extra.spread_rad < 0.0
                || extra.eye_height < 0.0
                || extra.interact > 3
                || !optional_slot(extra.spectate_slot)
                || b[19] != 0
            {
                return None;
            }
            Some(extra)
        } else {
            None
        };
        Some(Self {
            header,
            players,
            local,
            view,
        })
    }

    pub fn decode_for_map(bytes: &[u8], map: &Map) -> Option<Self> {
        let snapshot = Self::decode(bytes)?;
        // The cm representation can extend up to half a cm beyond non-integer
        // map bounds. The local prediction position is checked at full precision.
        let [west, east, north, south] = map.bounds;
        let on_map = |cm| {
            let v = from_cm(cm);
            (west - 0.0051..=east + 0.0051).contains(&v.x)
                && (north - 0.0051..=south + 0.0051).contains(&v.z)
                && (0.0..=327.0).contains(&v.y)
        };
        (ShutterState::from_flags(snapshot.header.flags)?.fits(map.shutters.len())
            && map.position_valid(snapshot.local.position)
            && on_map(snapshot.header.bomb_pos_cm)
            && snapshot.players.iter().all(|p| on_map(p.pos_cm)))
        .then_some(snapshot)
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    Shot = 1,
    Kill = 4,
    Footstep = 5,
    Land = 6,
    ReloadStart = 7,
    DryFire = 8,
    PlantStart = 10,
    Planted = 12,
    DefuseStart = 13,
    Defused = 14,
    Exploded = 15,
    BombBeep = 16,
    BombDropped = 17,
    BombPicked = 18,
    PhaseChange = 20,
    RoundEnd = 21,
    Scan = 22,
    Veil = 23,
    Anchor = 24,
    Reveal = 25,
    Disarm = 26,
    HitBody = 64,
    HitHead = 65,
    Purchase = 66,
    BuyDenied = 67,
}

impl EventKind {
    fn decode(kind: u8) -> Option<Self> {
        use EventKind::*;
        Some(match kind {
            1 => Shot,
            4 => Kill,
            5 => Footstep,
            6 => Land,
            7 => ReloadStart,
            8 => DryFire,
            10 => PlantStart,
            12 => Planted,
            13 => DefuseStart,
            14 => Defused,
            15 => Exploded,
            16 => BombBeep,
            17 => BombDropped,
            18 => BombPicked,
            20 => PhaseChange,
            21 => RoundEnd,
            22 => Scan,
            23 => Veil,
            24 => Anchor,
            25 => Reveal,
            26 => Disarm,
            64 => HitBody,
            65 => HitHead,
            66 => Purchase,
            67 => BuyDenied,
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Event {
    pub kind: EventKind,
    pub slot_a: u8,
    pub slot_b: u8,
    pub arg: u8,
    pub pos_cm: [i16; 3],
    pub tick_lo: u16,
}

impl Event {
    pub fn encode(self) -> [u8; EVENT_LEN] {
        let mut b = [0; EVENT_LEN];
        write(
            &mut b,
            0,
            &[self.kind as u8, self.slot_a, self.slot_b, self.arg],
        );
        write_cm(&mut b, 4, self.pos_cm);
        write(&mut b, 10, &self.tick_lo.to_le_bytes());
        b
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let b: &[u8; EVENT_LEN] = bytes.try_into().ok()?;
        let kind = EventKind::decode(b[0])?;
        if !optional_slot(b[1]) || !optional_slot(b[2]) {
            return None;
        }
        let arg = b[3];
        let valid_arg = match kind {
            EventKind::Shot | EventKind::DryFire | EventKind::ReloadStart => arg <= 4,
            EventKind::Kill => arg & 0x7f <= 4,
            EventKind::PhaseChange => arg <= 4,
            EventKind::RoundEnd => (1..=4).contains(&arg),
            EventKind::Purchase => matches!(arg, 2..=4 | 10),
            EventKind::BuyDenied => (1..=5).contains(&arg),
            _ => true,
        };
        valid_arg.then_some(Self {
            kind,
            slot_a: b[1],
            slot_b: b[2],
            arg,
            pos_cm: cm_at(b, 4)?,
            tick_lo: u16_at(b, 10)?,
        })
    }

    pub fn visible_to(self, slot: u8) -> bool {
        (self.kind as u8) < 64 || self.slot_a == slot || self.slot_b == slot
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CheckpointPlayer {
    pub slot: u8,
    pub team: Team,
    pub kind: SlotKind,
    pub difficulty: u8,
    pub spawn_index: u8,
    pub active: u8,
    pub primary_id: u8,
    pub armor: u8,
    pub money: u16,
    pub primary: Ammo,
    pub pistol: Ammo,
    pub kills: u8,
    pub deaths: u8,
    pub shot_counter: u16,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Checkpoint {
    pub tick: u32,
    pub seed: u32,
    pub content_hash: u32,
    pub epoch: u8,
    pub round_no: u8,
    pub scores: [u8; 2],
    pub losses: [u8; 2],
    pub solo: bool,
    pub players: Vec<CheckpointPlayer>,
}

const CHECKPOINT_HEADER: usize = 24;
const CHECKPOINT_PLAYER: usize = 18;
const CHECKPOINT_CHECKSUM: usize = 4;

impl Checkpoint {
    pub fn encode(&self) -> Vec<u8> {
        if self.players.len() > MAX_SLOTS {
            return Vec::new();
        }
        let content_len = CHECKPOINT_HEADER + CHECKPOINT_PLAYER * self.players.len();
        let mut b = vec![0; content_len + CHECKPOINT_CHECKSUM];
        write(
            &mut b,
            0,
            &[CHECKPOINT_TYPE, PROTO, self.players.len() as u8, self.epoch],
        );
        write(&mut b, 4, &self.tick.to_le_bytes());
        write(&mut b, 8, &self.seed.to_le_bytes());
        write(&mut b, 12, &self.content_hash.to_le_bytes());
        write(
            &mut b,
            16,
            &[
                self.round_no,
                self.scores[0],
                self.scores[1],
                self.losses[0],
                self.losses[1],
                u8::from(self.solo),
            ],
        );
        for (i, p) in self.players.iter().enumerate() {
            let b = &mut b[CHECKPOINT_HEADER + i * CHECKPOINT_PLAYER..][..CHECKPOINT_PLAYER];
            write(
                b,
                0,
                &[
                    p.slot,
                    p.team as u8,
                    p.kind as u8,
                    p.difficulty,
                    p.spawn_index,
                    p.active,
                    p.primary_id,
                    p.armor,
                ],
            );
            write(b, 8, &p.money.to_le_bytes());
            write(
                b,
                10,
                &[
                    p.primary.mag,
                    p.primary.reserve,
                    p.pistol.mag,
                    p.pistol.reserve,
                    p.kills,
                    p.deaths,
                ],
            );
            write(b, 16, &p.shot_counter.to_le_bytes());
        }
        let checksum = fnv1a32(&b[..content_len]);
        write(&mut b, content_len, &checksum.to_le_bytes());
        b
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let h = bytes.get(..CHECKPOINT_HEADER)?;
        let count = usize::from(h[2]);
        let content_len = CHECKPOINT_HEADER + CHECKPOINT_PLAYER * count;
        if h[0] != CHECKPOINT_TYPE
            || h[1] != PROTO
            || count > MAX_SLOTS
            || bytes.len() != content_len + CHECKPOINT_CHECKSUM
            || h[16] == 0
            || h[21] > 1
            || h[22] != 0
            || h[23] != 0
            || u16::from(h[16]) != 1 + u16::from(h[17]) + u16::from(h[18])
            || fnv1a32(&bytes[..content_len]) != u32_at(bytes, content_len)?
        {
            return None;
        }
        let mut players = Vec::with_capacity(count);
        let mut seen = [false; MAX_SLOTS];
        let mut spawns = [[false; 5]; 2];
        for b in bytes[CHECKPOINT_HEADER..content_len]
            .as_chunks::<CHECKPOINT_PLAYER>()
            .0
        {
            let seen = seen.get_mut(usize::from(b[0]))?;
            let team = Team::from_byte(b[1])?;
            let spawn = spawns[team as usize].get_mut(usize::from(b[4]))?;
            let kind = match b[2] {
                1 => SlotKind::Human,
                2 => SlotKind::Bot,
                _ => return None,
            };
            let money = u16_at(b, 8)?;
            if *seen
                || *spawn
                || b[3] > 2
                || (b[5] > 1 && (b[5] != b[6] || b[6] == NONE))
                || !primary_id(b[6])
                || b[7] > 100
                || money > 9000
                || (b[6] == NONE && (b[10] != 0 || b[11] != 0))
            {
                return None;
            }
            *seen = true;
            *spawn = true;
            players.push(CheckpointPlayer {
                slot: b[0],
                team,
                kind,
                difficulty: b[3],
                spawn_index: b[4],
                active: b[5],
                primary_id: b[6],
                armor: b[7],
                money,
                primary: Ammo {
                    mag: b[10],
                    reserve: b[11],
                },
                pistol: Ammo {
                    mag: b[12],
                    reserve: b[13],
                },
                kills: b[14],
                deaths: b[15],
                shot_counter: u16_at(b, 16)?,
            });
        }
        Some(Self {
            tick: u32_at(h, 4)?,
            seed: u32_at(h, 8)?,
            content_hash: u32_at(h, 12)?,
            epoch: h[3],
            round_no: h[16],
            scores: [h[17], h[18]],
            losses: [h[19], h[20]],
            solo: h[21] != 0,
            players,
        })
    }
}

pub fn layout_json() -> String {
    let mut layout = json!({
        "proto": PROTO, "maxSlots": MAX_SLOTS, "maxSnapshotLen": MAX_SNAPSHOT_LEN, "maxViewLen": MAX_VIEW_LEN,
        "types": { "input": INPUT_TYPE, "snapshot": SNAPSHOT_TYPE, "events": EVENTS_TYPE, "command": COMMAND_TYPE, "checkpoint": CHECKPOINT_TYPE },
        "input": { "size": INPUT_LEN, "seq": 0, "buttons": 4, "yaw": 6, "pitch": 8, "weaponSel": 10, "reserved": 11, "viewTick": 12 },
        "header": { "size": HEADER_LEN, "type": 0, "proto": 1, "flags": 2, "count": 3, "tick": 4, "ackSeq": 8,
            "phase": 12, "roundNo": 13, "scoreAtk": 14, "scoreDef": 15, "phaseTicksLeft": 16, "bombState": 18,
            "bombSlot": 19, "bombPosCm": 20, "plantProgress": 26, "defuseProgress": 27, "winner": 28, "reason": 29,
            "localSlot": 30, "epoch": 31 },
        "player": { "size": PLAYER_LEN, "slot": 0, "flags": 1, "posCm": 2, "yaw": 8, "pitch": 10, "hp": 12,
            "weaponId": 13, "shotSeq": 14, "kills": 15, "deaths": 16, "reserved": 17 },
        "local": { "size": LOCAL_LEN, "pos": 0, "vel": 12, "spray": 24, "money": 28, "armor": 30, "crouchTicks": 31,
            "primaryId": 32, "magPrimary": 33, "reservePrimary": 34, "magPistol": 35, "reservePistol": 36, "fireCd": 37,
            "reloadLeft": 38, "switchLeft": 39, "shotCounter": 40, "prevButtons": 42 },
        "view": { "size": VIEW_EXTRA_LEN, "recoilPitch": 0, "recoilYaw": 4, "spreadRad": 8, "eyeHeight": 12,
            "noiseLevel": 16, "interact": 17, "spectateSlot": 18, "reserved": 19 },
        "event": { "size": EVENT_LEN, "kind": 0, "slotA": 1, "slotB": 2, "arg": 3, "posCm": 4, "tickLo": 10 }
    });
    let enums = json!({
        "phase": { "buy": 0, "live": 1, "bombPlanted": 2, "roundEnd": 3, "matchEnd": 4 },
        "bombState": { "carried": 0, "dropped": 1, "planted": 2, "defused": 3, "exploded": 4 },
        "team": { "atk": 0, "def": 1 }, "winner": { "none": 0, "atk": 1, "def": 2 },
        "reason": { "elimination": 1, "time": 2, "explosion": 3, "defuse": 4 },
        "snapshotFlags": { "view": VIEW_FLAG, "fastForward": FAST_FORWARD_FLAG, "shutterMask": SHUTTER_MASK },
        "playerFlags": { "alive": ALIVE, "def": DEF_TEAM, "crouched": CROUCHED, "grounded": GROUNDED,
            "reloading": RELOADING, "scoped": SCOPED, "bot": BOT, "carrier": CARRIER },
        "buttons": { "forward": 1, "back": 2, "left": 4, "right": 8, "jump": 16, "crouch": 32, "walk": 64,
            "fire": 128, "scope": 256, "reload": 512, "use": 1024, "scan": 2048, "veil": 4096, "anchor": 8192 },
        "weaponSelection": { "none": 0, "primary": 1, "pistol": 2, "blade": 3 },
        "interact": { "none": 0, "plant": 1, "defuse": 2, "pickup": 3 },
        "eventKind": { "shot": 1, "kill": 4, "footstep": 5, "land": 6, "reloadStart": 7, "dryFire": 8,
            "plantStart": 10, "planted": 12, "defuseStart": 13, "defused": 14, "exploded": 15, "bombBeep": 16,
            "bombDropped": 17, "bombPicked": 18, "phaseChange": 20, "roundEnd": 21, "scan": 22, "veil": 23,
            "anchor": 24, "reveal": 25, "disarm": 26, "hitBody": 64,
            "hitHead": 65, "purchase": 66, "buyDenied": 67 },
        "none": NONE
    });
    layout.as_object_mut().expect("layout is an object").extend(
        enums
            .as_object()
            .expect("enumerations are an object")
            .clone(),
    );
    layout.to_string()
}
