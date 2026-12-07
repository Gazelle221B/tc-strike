use serde::Serialize;

use crate::{math::Vec3, params::EconomyParams};

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Team {
    Atk = 0,
    Def = 1,
}

impl Team {
    pub fn from_byte(value: u8) -> Option<Self> {
        match value {
            0 => Some(Self::Atk),
            1 => Some(Self::Def),
            _ => None,
        }
    }

    pub fn other(self) -> Self {
        match self {
            Self::Atk => Self::Def,
            Self::Def => Self::Atk,
        }
    }

    pub fn winner_byte(self) -> u8 {
        self as u8 + 1
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Phase {
    Buy = 0,
    Live = 1,
    BombPlanted = 2,
    RoundEnd = 3,
    MatchEnd = 4,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Reason {
    Elimination = 1,
    Time = 2,
    Explosion = 3,
    Defuse = 4,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum BombState {
    Carried = 0,
    Dropped = 1,
    Planted = 2,
    Defused = 3,
    Exploded = 4,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Bomb {
    pub state: BombState,
    pub carrier: Option<u8>,
    pub position: Vec3,
    pub plant_progress: u16,
    pub defuse_progress: u16,
    pub defuser: Option<u8>,
}

impl Default for Bomb {
    fn default() -> Self {
        Self {
            state: BombState::Carried,
            carrier: None,
            position: Vec3::ZERO,
            plant_progress: 0,
            defuse_progress: 0,
            defuser: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Round {
    pub phase: Phase,
    pub ticks_left: u16,
    pub number: u8,
    pub scores: [u8; 2],
    pub loss_streaks: [u8; 2],
    pub outcome: Option<(Team, Reason)>,
    pub bomb: Bomb,
}

impl Round {
    pub fn new(buy_ticks: u16) -> Self {
        Self {
            phase: Phase::Buy,
            ticks_left: buy_ticks,
            number: 1,
            scores: [0; 2],
            loss_streaks: [0; 2],
            outcome: None,
            bomb: Bomb::default(),
        }
    }

    pub fn change_phase(&mut self, phase: Phase, ticks: u16) {
        self.phase = phase;
        self.ticks_left = ticks;
    }

    pub fn winner(&self, alive: [usize; 2]) -> Option<(Team, Reason)> {
        match self.phase {
            Phase::Live if alive[Team::Atk as usize] == 0 => Some((Team::Def, Reason::Elimination)),
            Phase::Live if alive[Team::Def as usize] == 0 => Some((Team::Atk, Reason::Elimination)),
            Phase::Live if self.ticks_left == 0 => Some((Team::Def, Reason::Time)),
            Phase::BombPlanted if self.bomb.state == BombState::Defused => {
                Some((Team::Def, Reason::Defuse))
            }
            Phase::BombPlanted if self.ticks_left == 0 => Some((Team::Atk, Reason::Explosion)),
            Phase::BombPlanted if alive[Team::Def as usize] == 0 => {
                Some((Team::Atk, Reason::Elimination))
            }
            _ => None,
        }
    }

    pub fn rewards(&mut self, winner: Team, economy: &EconomyParams) -> [u16; 2] {
        let won = winner as usize;
        let lost = winner.other() as usize;

        let loss = economy.loss_base.saturating_add(
            economy
                .loss_step
                .saturating_mul(u16::from(self.loss_streaks[lost])),
        );
        let mut rewards = [0; 2];
        rewards[won] = economy.win_reward;
        rewards[lost] = loss.min(economy.loss_cap);
        self.loss_streaks[won] = 0;
        self.loss_streaks[lost] = self.loss_streaks[lost].saturating_add(1);
        rewards
    }
}
