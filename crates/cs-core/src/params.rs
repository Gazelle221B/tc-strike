use serde::{Deserialize, Serialize};

use crate::math::HZ;

pub const DEFAULT_JSON: &str = include_str!("../params/default.json");

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Params {
    pub tick_rate: u32,
    pub max_rewind_ticks: u32,
    pub history_ticks: u32,
    #[serde(rename = "move")]
    pub movement: MoveParams,
    pub combat: CombatParams,
    pub round: RoundParams,
    pub economy: EconomyParams,
    pub bomb: BombParams,
    pub noise: NoiseParams,
    pub bots: BotParams,
    pub view: ViewParams,
    pub weapons: [WeaponParams; 5],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveParams {
    pub gravity: f32,
    pub jump_speed: f32,
    pub accel: f32,
    pub friction: f32,
    pub stop_speed: f32,
    pub air_accel: f32,
    pub air_wish_cap: f32,
    pub walk_mult: f32,
    pub crouch_mult: f32,
    pub bhop_cap: f32,
    pub half_width: f32,
    pub height: f32,
    pub crouch_height: f32,
    pub eye: f32,
    pub crouch_eye: f32,
    pub crouch_ticks: u8,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CombatParams {
    pub head_radius: f32,
    pub head_offset: f32,
    pub body_radius: f32,
    pub body_top_offset: f32,
    pub switch_sec: f32,
    pub spray_delay_sec: f32,
    pub spray_recovery_per_sec: f32,
    pub accuracy_threshold: f32,
    pub accuracy_span: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoundParams {
    pub team_size: u8,
    pub buy_sec: f32,
    pub first_buy_sec: f32,
    pub live_sec: f32,
    pub round_end_sec: f32,
    pub match_end_sec: f32,
    pub wins_required: u8,
    pub side_swap_after: u8,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EconomyParams {
    pub start_money: u16,
    pub max_money: u16,
    pub win_reward: u16,
    pub loss_base: u16,
    pub loss_step: u16,
    pub loss_cap: u16,
    pub objective_reward: u16,
    pub armor_price: u16,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BombParams {
    pub bomb_sec: f32,
    pub plant_sec: f32,
    pub defuse_sec: f32,
    pub pickup_radius: f32,
    pub defuse_radius: f32,
    pub blast_radius: f32,
    pub blast_damage: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoiseParams {
    pub footstep_radius: f32,
    pub footstep_speed_frac: f32,
    pub footstep_distance: f32,
    pub land_radius: f32,
    pub land_min_speed: f32,
    pub reload_radius: f32,
    pub interact_radius: f32,
    pub beep_sec: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotParams {
    pub warmup_rounds: u8,
    pub perception_ticks: u8,
    pub fov_deg: f32,
    pub burst_min: u8,
    pub burst_max: u8,
    pub burst_pause_sec: f32,
    pub easy: DifficultyParams,
    pub normal: DifficultyParams,
    pub hard: DifficultyParams,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DifficultyParams {
    pub reaction_ms: u16,
    pub turn_deg_per_sec: f32,
    pub aim_error_deg: f32,
    pub head_aim_rate: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ViewParams {
    pub kick_scale: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WeaponParams {
    pub id: u8,
    pub name: String,
    pub price: u16,
    pub damage: f32,
    pub head_multiplier: f32,
    pub armor_penetration: f32,
    pub fire_interval_ticks: u8,
    pub automatic: bool,
    pub magazine: u8,
    pub reserve: u8,
    pub reload_sec: f32,
    pub move_speed: f32,
    pub kill_reward: u16,
    pub base_deg: f32,
    pub crouch_spread_mult: f32,
    pub move_deg: f32,
    pub air_deg: f32,
    pub recoil_v: f32,
    pub recoil_v_cap: u8,
    pub recoil_h: f32,
    pub h_start: u8,
    pub h_freq: f32,
    pub spray_grow: f32,
    pub spray_cap: u8,
    pub range_decay: f32,
    pub noise_radius: f32,
    pub range: f32,
    pub scope: Option<ScopeParams>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScopeParams {
    pub base_deg: f32,
    pub move_mult: f32,
    pub fov_deg: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct TickTimes {
    pub first_buy: u16,
    pub buy: u16,
    pub live: u16,
    pub bomb: u16,
    pub round_end: u16,
    pub match_end: u16,
    pub plant: u16,
    pub defuse: u16,
    pub beep: u16,
    pub switch: u8,
    pub reload: [u8; 5],
    pub spray_delay: u16,
}

pub fn seconds_to_ticks(seconds: f32) -> u16 {
    libm::roundf(seconds * HZ as f32) as u16
}

fn positive(values: &[f32]) -> bool {
    values.iter().all(|value| value.is_finite() && *value > 0.0)
}

fn unit(value: f32) -> bool {
    (0.0..=1.0).contains(&value)
}

fn duration(value: f32, max: u16) -> bool {
    let rounded = libm::roundf(value * HZ as f32);
    (1.0..=f32::from(max)).contains(&rounded)
}

impl Params {
    pub fn from_json(json: &str) -> Result<Self, String> {
        let params: Self = serde_json::from_str(json).map_err(|error| error.to_string())?;
        params.validate()?;
        Ok(params)
    }

    pub fn validate(&self) -> Result<(), String> {
        let m = &self.movement;
        let c = &self.combat;
        if self.tick_rate != HZ
            || self.history_ticks != 16
            || self.max_rewind_ticks > 13
            || !(1..=5).contains(&self.round.team_size)
            || self.round.wins_required == 0
            || self.round.wins_required > 127
            || self.round.side_swap_after == 0
        {
            return Err("invalid tick or match configuration".into());
        }
        if !positive(&[
            m.gravity,
            m.jump_speed,
            m.accel,
            m.friction,
            m.stop_speed,
            m.air_accel,
            m.air_wish_cap,
            m.half_width,
            m.height,
            m.crouch_height,
            m.eye,
            m.crouch_eye,
            m.bhop_cap,
            c.head_radius,
            c.head_offset,
            c.body_radius,
            c.body_top_offset,
            c.spray_recovery_per_sec,
            c.accuracy_span,
        ]) || !unit(m.walk_mult)
            || !unit(m.crouch_mult)
            || m.bhop_cap < 1.0
            || m.crouch_height > m.height
            || m.crouch_eye >= m.crouch_height
            || m.eye >= m.height
            || m.crouch_ticks == 0
            || c.body_top_offset + c.body_radius > m.crouch_height
            || c.head_offset + c.head_radius > m.crouch_height
            || !unit(c.accuracy_threshold)
        {
            return Err("invalid movement or hit geometry".into());
        }
        if ![
            self.round.first_buy_sec,
            self.round.buy_sec,
            self.round.live_sec,
            self.bomb.bomb_sec,
            self.round.round_end_sec,
            self.round.match_end_sec,
            self.bomb.plant_sec,
            self.bomb.defuse_sec,
            self.noise.beep_sec,
            c.spray_delay_sec,
            self.bots.burst_pause_sec,
        ]
        .into_iter()
        .all(|value| duration(value, u16::MAX))
            || !duration(c.switch_sec, u8::MAX.into())
        {
            return Err("duration is outside the supported tick range".into());
        }
        let e = &self.economy;
        if e.max_money > 9000
            || e.start_money > e.max_money
            || e.loss_base > e.loss_cap
            || e.armor_price > e.max_money
            || e.armor_price == 0
        {
            return Err("invalid economy".into());
        }
        let b = &self.bomb;
        let n = &self.noise;
        let bot = &self.bots;
        if !positive(&[
            b.pickup_radius,
            b.defuse_radius,
            b.blast_radius,
            b.blast_damage,
            n.footstep_radius,
            n.footstep_distance,
            n.land_radius,
            n.land_min_speed,
            n.reload_radius,
            n.interact_radius,
            bot.fov_deg,
        ]) || !unit(n.footstep_speed_frac)
            || !unit(self.view.kick_scale)
            || bot.fov_deg > 360.0
            || bot.perception_ticks == 0
            || bot.burst_min == 0
            || bot.burst_min > bot.burst_max
            || [&bot.easy, &bot.normal, &bot.hard].iter().any(|d| {
                d.reaction_ms == 0
                    || !positive(&[d.turn_deg_per_sec, d.aim_error_deg])
                    || !unit(d.head_aim_rate)
            })
        {
            return Err("invalid bomb, noise, bot or view tuning".into());
        }
        for (id, w) in self.weapons.iter().enumerate() {
            if usize::from(w.id) != id
                || w.name.trim().is_empty()
                || w.fire_interval_ticks == 0
                || !positive(&[
                    w.damage,
                    w.head_multiplier,
                    w.move_speed,
                    w.range,
                    w.range_decay,
                ])
                || !unit(w.armor_penetration)
                || !unit(w.crouch_spread_mult)
                || w.range_decay > 1.0
                || [
                    w.base_deg,
                    w.move_deg,
                    w.air_deg,
                    w.recoil_v,
                    w.recoil_h,
                    w.h_freq,
                    w.spray_grow,
                    w.noise_radius,
                ]
                .iter()
                .any(|value| !value.is_finite() || *value < 0.0)
                || w.base_deg.max(w.scope.as_ref().map_or(0.0, |s| s.base_deg))
                    + w.move_deg
                    + w.air_deg
                    + w.spray_grow * f32::from(w.spray_cap)
                    >= 90.0
                || w.price > e.max_money
                || (id < 2 && w.price != 0)
                || (id >= 2 && w.price == 0)
                || (id == 0 && (w.reload_sec != 0.0 || w.magazine != 0 || w.reserve != 0))
                || (id != 0 && (w.magazine == 0 || !duration(w.reload_sec, u8::MAX.into())))
                || (id == 4) != w.scope.is_some()
                || w.scope.as_ref().is_some_and(|s| {
                    !unit(s.move_mult) || !positive(&[s.base_deg, s.fov_deg]) || s.fov_deg >= 180.0
                })
            {
                return Err(format!("invalid weapon at index {id}"));
            }
        }
        Ok(())
    }

    pub fn ticks(&self) -> TickTimes {
        TickTimes {
            first_buy: seconds_to_ticks(self.round.first_buy_sec),
            buy: seconds_to_ticks(self.round.buy_sec),
            live: seconds_to_ticks(self.round.live_sec),
            bomb: seconds_to_ticks(self.bomb.bomb_sec),
            round_end: seconds_to_ticks(self.round.round_end_sec),
            match_end: seconds_to_ticks(self.round.match_end_sec),
            plant: seconds_to_ticks(self.bomb.plant_sec),
            defuse: seconds_to_ticks(self.bomb.defuse_sec),
            beep: seconds_to_ticks(self.noise.beep_sec),
            switch: seconds_to_ticks(self.combat.switch_sec) as u8,
            reload: std::array::from_fn(|id| seconds_to_ticks(self.weapons[id].reload_sec) as u8),
            spray_delay: seconds_to_ticks(self.combat.spray_delay_sec),
        }
    }
}

impl Default for Params {
    fn default() -> Self {
        Self::from_json(DEFAULT_JSON).expect("embedded parameters are valid")
    }
}
