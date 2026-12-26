use std::f32::consts::{PI, TAU};

use serde::Serialize;

use crate::{
    map::Aabb,
    math::{
        atan2f, cosf, forward, hash32, pitch_radians, quantize_pitch, quantize_yaw, yaw_radians,
        Pcg32, Vec3, DT, HZ,
    },
    params::DifficultyParams,
    player::{
        InputCmd, PlayerState, SlotKind, ANCHOR, BACK, CROUCH, FIRE, FORWARD, JUMP, LEFT, RELOAD,
        RIGHT, SCAN, SCOPE, USE, VEIL, WALK,
    },
    round::{BombState, Phase, Team},
    tactics::{Device, Gadget},
    weapon,
    world::{World, ARMOR_ITEM},
};

const SMG: u8 = 2;
const RIFLE: u8 = 3;

#[derive(Default, Serialize)]
pub struct BotMemory {
    target: Option<u8>,
    acquired: u32,
    #[serde(rename = "heard")] // Preserve the state hash layout for unchanged memories.
    contact: Option<(Vec3, u32)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retriever: Option<u8>,
    route: Vec<Vec3>,
    destination: Option<Vec3>,
    routed_at: u32,
    passed_lane: bool,
    hold_until: u32,
    burst_left: u8,
    shot: Option<u16>,
    bought: bool,
    /// Consecutive ticks an enemy anchor has been in view.
    #[serde(skip_serializing_if = "Option::is_none")]
    noticed: Option<u32>,
}

pub(crate) fn purchases(world: &World, slot: usize, memory: &mut BotMemory) -> [Option<u8>; 2] {
    let player = world.players[slot].as_ref().expect("bot slot is occupied");
    if world.round.phase != Phase::Buy || memory.bought {
        return [None, None];
    }
    memory.bought = true;
    let armor = if player.armor < 100 {
        world.params.economy.armor_price
    } else {
        0
    };
    let primary = [RIFLE, SMG].into_iter().find(|&id| {
        world.params.weapons[usize::from(id)]
            .price
            .saturating_add(armor)
            <= player.money
    });
    let exhausted =
        player.loadout.primary_ammo.mag == 0 && player.loadout.primary_ammo.reserve == 0;
    let upgrade = primary.filter(|&id| {
        player
            .loadout
            .primary
            .is_none_or(|current| current < id || exhausted)
    });
    [
        upgrade,
        (player.armor < 100 && armor <= player.money).then_some(ARMOR_ITEM),
    ]
}

#[derive(Clone, Copy)]
enum Action<'a> {
    Advance(Vec3),
    /// Stand exactly here, beside the crate a bomb rests on.
    Reach(Vec3),
    /// Jump up to a dropped bomb that is out of reach from the floor.
    Climb,
    Hold(Vec3, f32),
    Engage(&'a PlayerState),
    Plant,
    Defuse,
    Reload,
    /// Fire at a fixed point: a sensor, or a remembered position behind smoke.
    Shoot(Vec3),
}

fn perceive<'a>(
    world: &'a World,
    player: &PlayerState,
    slot: u8,
    heading: Vec3,
    memory: &mut BotMemory,
) -> Option<&'a PlayerState> {
    let tick = world.tick_count;
    let settings = &world.params.bots;
    let movement = &world.params.movement;
    let eye = player.eye(movement);
    let period = u32::from(settings.perception_ticks).max(1);
    let cutoff = cosf(settings.fov_deg.to_radians() * 0.5);
    let in_sight = |enemy: &PlayerState| {
        let spot = enemy.eye(movement);
        enemy.alive()
            && enemy.team != player.team
            && heading.dot((spot - eye).normalized()) >= cutoff
            && world.sight(eye, spot)
    };
    // New targets are acquired on perception ticks. Break tracking immediately
    // when cover intervenes, including while seeking cover for a reload.
    let tracked = memory
        .target
        .and_then(|i| world.players[usize::from(i)].as_ref())
        .filter(|p| in_sight(p));
    if tracked.is_none() {
        memory.target = None;
    }
    if tick.wrapping_add(u32::from(slot)).is_multiple_of(period) {
        if memory.target.is_none() {
            memory.target = world
                .players
                .iter()
                .enumerate()
                .filter_map(|(index, enemy)| {
                    let enemy = enemy.as_ref().filter(|enemy| in_sight(enemy))?;
                    let delta = enemy.eye(movement) - eye;
                    Some((index as u8, delta.dot(delta)))
                })
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(index, _)| index);
            memory.acquired = tick;
        }
        memory.contact = world
            .bot_noises()
            .rev()
            .find_map(|noise| {
                (noise.team != player.team
                    && (noise.position - player.position).length() <= noise.radius)
                    .then_some((noise.position, noise.tick))
            })
            .filter(|&(_, at)| {
                memory
                    .contact
                    .is_none_or(|(_, prev)| tick.wrapping_sub(at) < tick.wrapping_sub(prev))
            })
            .or(memory.contact);
    }
    let target = memory
        .target
        .and_then(|i| world.players[usize::from(i)].as_ref());
    if let Some(enemy) = target {
        memory.contact = Some((enemy.position, tick));
    }
    target
}

pub fn think(world: &World, slot: u8, memory: &mut BotMemory) -> InputCmd {
    let Some(player) = world
        .players
        .get(usize::from(slot))
        .and_then(Option::as_ref)
    else {
        return InputCmd::default();
    };
    let tick = world.tick_count;
    let mut cmd = InputCmd {
        seq: tick,
        yaw: player.yaw,
        pitch: player.pitch,
        view_tick: tick,
        ..InputCmd::default()
    };
    if !player.alive() || !matches!(world.round.phase, Phase::Live | Phase::BombPlanted) {
        return cmd;
    }

    let params = &world.params;
    let settings = &params.bots;
    let level = if world.round.number <= settings.warmup_rounds {
        0
    } else {
        player.difficulty
    };
    let difficulty = match level {
        0 => &settings.easy,
        2 => &settings.hard,
        _ => &settings.normal,
    };
    let movement = &params.movement;
    let eye = player.eye(movement);
    let yaw = yaw_radians(player.yaw);
    let pitch = pitch_radians(player.pitch);
    let visible = perceive(world, player, slot, forward(yaw, pitch), memory);
    if player.team == Team::Atk {
        // Commit to a pickup until it succeeds or the retriever dies. Re-electing
        // by Euclidean distance each tick can swap roles on every bend.
        if world.round.bomb.state != BombState::Dropped {
            memory.retriever = None;
        } else if memory.retriever.is_none_or(|i| {
            world.players[usize::from(i)]
                .as_ref()
                .is_none_or(|p| !p.alive() || p.team != Team::Atk || p.kind != SlotKind::Bot)
        }) {
            memory.retriever = closest_bot(world, Team::Atk);
        }
    }

    let w = &player.loadout;
    let weapon = &params.weapons[usize::from(w.active)];
    let ammo = if w.active == weapon::PISTOL {
        w.pistol_ammo
    } else {
        w.primary_ammo
    };
    if memory.shot != Some(w.shot_counter) {
        if memory.shot.is_some() && w.active == RIFLE && memory.burst_left > 0 {
            memory.burst_left -= 1;
            if memory.burst_left == 0 {
                memory.hold_until =
                    tick.wrapping_add(libm::ceilf(settings.burst_pause_sec * HZ as f32) as u32);
            }
        }
        memory.shot = Some(w.shot_counter);
    }

    // Beginners neither recognize enemy devices nor play around them.
    let threat = (level > 0)
        .then(|| visible_device(world, player, forward(yaw, pitch)))
        .flatten();
    memory.noticed = threat
        .filter(|d| d.kind == Gadget::Anchor)
        .map(|_| memory.noticed.unwrap_or(0) + 1);
    let shoot = if visible.is_none() && w.active != weapon::BLADE && ammo.mag > 0 {
        target_point(world, player, slot, memory, difficulty, threat)
    } else {
        None
    };

    let defusing = world.round.phase == Phase::BombPlanted
        && player.team == Team::Def
        && closest_defender(world) == Some(slot);
    let bomb = &world.round.bomb;
    let seconds_left = world.round.ticks_left as f32 / HZ as f32;
    let reacted = tick.wrapping_sub(memory.acquired)
        >= (u32::from(difficulty.reaction_ms) * HZ).div_ceil(1000);
    // Top up a survivor's magazine on the way out of spawn, before contact.
    let top_up = world.round.phase == Phase::Live
        && memory.contact.is_none()
        && ammo.mag < weapon.magazine / 2
        && ammo.reserve > 0;
    let action = if world.can_plant(slot)
        && (visible.is_none()
            || bomb.plant_progress > 0
            || seconds_left <= params.bomb.plant_sec + 1.0)
    {
        Action::Plant
    } else if defusing
        && world.can_defuse(slot)
        && (visible.is_none()
            // Break off to fight after reacting, unless almost done or out of time.
            || (bomb.defuser == Some(slot)
                && (!reacted || f32::from(bomb.defuse_progress) / HZ as f32 >= params.bomb.defuse_sec - 0.6))
            || seconds_left <= params.bomb.defuse_sec + 1.0)
    {
        Action::Defuse
    } else if (w.reload_left > 0 && !top_up) || (w.active != 0 && ammo.mag == 0 && ammo.reserve > 0)
    {
        Action::Reload
    } else if let Some(enemy) = visible {
        Action::Engage(enemy)
    } else if let Some(point) = shoot {
        Action::Shoot(point)
    } else {
        objective(world, player, slot, memory, defusing)
    };

    let turn = difficulty.turn_deg_per_sec.to_radians() * DT;
    match action {
        Action::Plant | Action::Defuse => cmd.buttons = USE,
        Action::Reload => {
            cmd.buttons = RELOAD;
            if let Some(target) = visible {
                let away = (player.position - target.position)
                    .horizontal()
                    .normalized();
                let right = Vec3::new(-away.z, 0.0, away.x);
                let space = |direction| {
                    let end = player.position + direction * 0.8;
                    world.map.walkable_segment(
                        player.position,
                        end,
                        movement.half_width,
                        movement.height,
                    )
                };
                if let Some(direction) = [away, right, right * -1.0]
                    .into_iter()
                    .filter(|&direction| space(direction))
                    .min_by_key(|&direction| world.los(target.eye(movement), eye + direction * 0.8))
                {
                    cmd.buttons |= steer(direction, yaw);
                }
            }
        }
        Action::Shoot(point) => {
            let (target_yaw, target_pitch) = angles(point - eye);
            let target_yaw = target_yaw - weapon::recoil_yaw(weapon, w.spray);
            let target_pitch = target_pitch - weapon::recoil_pitch(weapon, w.spray);
            aim_at(&mut cmd, [yaw, pitch], [target_yaw, target_pitch], turn);
            if player.grounded
                && player.velocity.horizontal().length() < 0.18
                && wrap(target_yaw - yaw).abs() <= turn
                && (target_pitch - pitch).abs() <= turn
                && w.spray < 3.0
                && w.fire_cd <= 1
                && w.switch_left <= 1
                && (weapon.automatic || player.prev_buttons & FIRE == 0)
            {
                cmd.buttons |= FIRE;
            }
        }
        Action::Engage(target) => {
            let mut rng = Pcg32::new(hash32(
                world.seed,
                slot,
                u32::from(w.shot_counter) ^ (u32::from(world.round.number) << 16),
            ));
            let prefer_head = rng.unit() < difficulty.head_aim_rate;
            let height = target.height(movement);
            let body = target.position + Vec3::new(0.0, height * 0.60, 0.0);
            let head = target.position + Vec3::new(0.0, height - params.combat.head_offset, 0.0);
            let aim = if !prefer_head && world.sight(eye, body) {
                body
            } else if world.sight(eye, head) {
                head
            } else {
                // The visible eye can just clear a crate while the head center
                // is still below it. Use the exposed part of the hit sphere.
                target.eye(movement)
            };
            let error = difficulty.aim_error_deg.to_radians();
            let (desired_yaw, desired_pitch) = angles(aim - eye);
            // Tighten angular error at distance, where the apparent target is smaller.
            let error = error.min(0.65 / (aim - eye).length().max(1.0));
            let target_yaw = desired_yaw + (rng.unit() * 2.0 - 1.0) * error
                - weapon::recoil_yaw(weapon, w.spray);
            let target_pitch = desired_pitch + (rng.unit() * 2.0 - 1.0) * error * 0.65
                - weapon::recoil_pitch(weapon, w.spray);
            aim_at(&mut cmd, [yaw, pitch], [target_yaw, target_pitch], turn);
            if w.active != 0 && ammo.mag == 0 && ammo.reserve == 0 {
                cmd.weapon_sel = if w.active != weapon::PISTOL
                    && (w.pistol_ammo.mag > 0 || w.pistol_ammo.reserve > 0)
                {
                    2
                } else {
                    3
                };
            }
            if weapon.scope.is_some() && !w.scoped && player.prev_buttons & SCOPE == 0 {
                cmd.buttons |= SCOPE;
            }
            let aim_ready =
                wrap(target_yaw - yaw).abs() <= turn && (target_pitch - pitch).abs() <= turn;
            let still = player.grounded && player.velocity.horizontal().length() < 0.18;
            // Brace for a long shot only when the lower sightline clears cover.
            if still
                && w.active != weapon::BLADE
                && (aim - eye).length() > 12.0
                && world.sight(
                    player.position + Vec3::new(0.0, movement.crouch_eye, 0.0),
                    target.eye(movement),
                )
            {
                cmd.buttons |= CROUCH;
            }
            let rested =
                memory.burst_left > 0 || tick.wrapping_sub(memory.hold_until) <= i32::MAX as u32;
            if reacted
                && still
                && aim_ready
                && rested
                && w.fire_cd <= 1
                && w.switch_left <= 1
                && (weapon.automatic || player.prev_buttons & FIRE == 0)
                && (aim - eye).length() <= weapon.range
            {
                if w.active == RIFLE && memory.burst_left == 0 {
                    let span = u32::from(settings.burst_max) - u32::from(settings.burst_min) + 1;
                    memory.burst_left = settings.burst_min + (rng.next_u32() % span) as u8;
                }
                cmd.buttons |= FIRE;
            } else if w.active == weapon::BLADE
                && (target.position - player.position).length() > 1.1
            {
                // Seeing over a low crate does not mean we can run through it.
                if let Some(next) = navigate(world, player.position, target.position, memory) {
                    let offset = next - player.position;
                    aim_at(&mut cmd, [yaw, pitch], [angles(offset).0, 0.0], turn);
                    cmd.buttons |= steer(offset, yaw_radians(cmd.yaw));
                    if offset.length() < 1.5 {
                        cmd.buttons |= WALK;
                    }
                }
            }
        }
        Action::Climb => {
            let offset = world.round.bomb.position - player.position;
            aim_at(&mut cmd, [yaw, pitch], [angles(offset).0, 0.0], turn);
            cmd.buttons |= steer(offset.horizontal(), yaw_radians(cmd.yaw));
            if player.grounded && offset.y > 0.0 && player.prev_buttons & JUMP == 0 {
                cmd.buttons |= JUMP;
            }
        }
        Action::Advance(goal) | Action::Hold(goal, _) | Action::Reach(goal) => {
            // A post someone already stands on is held from beside them.
            let taken = |post: Vec3| {
                teammates(world, player, slot).any(|(leads, other)| {
                    leads
                        && (other.position - post).length() < ABREAST
                        && other.velocity.horizontal().length() < 1.0
                })
            };
            let tolerance = match action {
                Action::Reach(_) => 0.05,
                Action::Hold(post, _) if taken(post) => 1.0,
                _ => 0.3,
            };
            let arrived = (goal - player.position).horizontal().length() <= tolerance;
            let settled = match action {
                Action::Hold(_, heading) if arrived => Some(heading),
                _ => None,
            };
            let utility = utility(world, player, slot, memory, level, settled);
            if !arrived {
                if let Some(next) = navigate(world, player.position, goal, memory) {
                    let offset = (next - player.position).horizontal();
                    let look = memory
                        .contact
                        .filter(|&(p, at)| {
                            tick.wrapping_sub(at) < 2 * HZ
                                && (p - player.position).length() > 1.0
                                && world.los(eye, p + Vec3::new(0.0, movement.eye, 0.0))
                        })
                        .map_or(offset, |(p, _)| p - player.position);
                    let aim = utility.map_or([angles(look).0, 0.0], |(_, aim)| aim);
                    aim_at(&mut cmd, [yaw, pitch], aim, turn);
                    // Leave room for a teammate ahead in a narrow approach. Side by
                    // side, exactly one of the two waits for the other to pull ahead.
                    let heading = offset.normalized();
                    let ahead = |(leads, other): (bool, &PlayerState)| {
                        let delta = other.position - player.position;
                        let lead = delta.dot(heading);
                        let moving_on = if lead.abs() <= 0.15 {
                            leads && other.velocity.dot(heading) > 0.0
                        } else {
                            lead > 0.0 && delta.dot(other.velocity) > 0.0
                        };
                        moving_on.then_some(delta.length())
                    };
                    let room = teammates(world, player, slot)
                        .filter_map(ahead)
                        .fold(f32::INFINITY, f32::min);
                    if room > ABREAST {
                        cmd.buttons |= steer(offset, yaw_radians(cmd.yaw));
                    }
                    // Slip past a visible sensor or pulse at walking pace.
                    if offset.length() < 0.85 || room < 2.0 || threat.is_some() {
                        cmd.buttons |= WALK;
                    }
                }
            } else if let Action::Hold(_, heading) = action {
                cmd.buttons |= CROUCH;
                let look = memory
                    .contact
                    .filter(|&(pos, at)| {
                        // Distant gunfire behind a wall needn't pull us off our angle.
                        let distance = (pos - player.position).length();
                        tick.wrapping_sub(at) < 2 * HZ
                            && distance > 0.6
                            && (distance <= params.noise.footstep_radius
                                || world.los(eye, pos + Vec3::new(0.0, movement.eye, 0.0)))
                    })
                    .map_or(heading, |(pos, _)| angles(pos - player.position).0);
                let aim = utility.map_or([look, 0.0], |(_, aim)| aim);
                aim_at(&mut cmd, [yaw, pitch], aim, turn);
            }
            if let Some((kind, [aim_yaw, aim_pitch])) = utility {
                let aligned = wrap(aim_yaw - yaw_radians(cmd.yaw)).abs() < 0.01
                    && (aim_pitch - pitch_radians(cmd.pitch)).abs() < 0.01;
                if aligned {
                    cmd.buttons |= kind.button();
                }
            }
        }
    }
    if top_up && !cmd.down(USE | SCAN | VEIL | ANCHOR | FIRE) {
        cmd.buttons |= RELOAD;
    }
    // Once a fight is on, only step aside while there is no shot to steady for.
    let shooting = matches!(action, Action::Engage(_) | Action::Shoot(_))
        && reacted
        && tick.wrapping_sub(memory.hold_until) <= i32::MAX as u32;
    if !shooting && !cmd.down(USE | FIRE | FORWARD | BACK | LEFT | RIGHT) {
        // Whoever has only just walked into the fight leaves the spot to the other.
        let arriving = matches!(action, Action::Engage(_)) && !reacted;
        let yaw = yaw_radians(cmd.yaw);
        cmd.buttons |= make_room(world, player, slot, yaw, arriving).unwrap_or(0);
    }
    cmd
}

/// Closer than this, a bot lets a teammate moving the same way go first.
const ABREAST: f32 = 0.6;

/// Living teammates, each with whether this bot gives way to them. People never
/// have to, and between two bots the lower slot has priority.
fn teammates<'a>(
    world: &'a World,
    player: &PlayerState,
    slot: u8,
) -> impl Iterator<Item = (bool, &'a PlayerState)> {
    let team = player.team;
    (0..)
        .zip(&world.players)
        .filter_map(|(index, p)| Some((index, p.as_ref()?)))
        .filter(move |&(index, p)| index != slot && p.team == team && p.alive())
        .map(move |(index, p)| (index < slot || p.kind == SlotKind::Human, p))
}

/// The strafe that separates a standing bot from a teammate on the same spot.
fn make_room(
    world: &World,
    player: &PlayerState,
    slot: u8,
    yaw: f32,
    arriving: bool,
) -> Option<u16> {
    let movement = &world.params.movement;
    let (_, other) = teammates(world, player, slot).find(|(leads, other)| {
        (*leads || arriving)
            && (other.position - player.position).length() < movement.half_width
            && other.velocity.horizontal().length() < 1.0
    })?;
    let right = forward(yaw - PI * 0.5, 0.0);
    // Finish a step already under way instead of turning back beside a wall.
    let drift = player.velocity.dot(right);
    let lean = if drift.abs() > 0.1 {
        drift
    } else {
        (player.position - other.position).dot(right)
    };
    let (near, far) = if lean < 0.0 {
        ((LEFT, right * -1.0), (RIGHT, right))
    } else {
        ((RIGHT, right), (LEFT, right * -1.0))
    };
    [near, far, (BACK, forward(yaw, 0.0) * -1.0)]
        .into_iter()
        .find(|&(_, direction)| {
            world.map.walkable_segment(
                player.position,
                player.position + direction * 0.6,
                // Sliding along a wall is fine.
                movement.half_width - 0.001,
                movement.height,
            )
        })
        .map(|(button, _)| button)
}

/// The nearest enemy scan or anchor in the bot's own view.
fn visible_device<'a>(world: &'a World, player: &PlayerState, heading: Vec3) -> Option<&'a Device> {
    let eye = player.eye(&world.params.movement);
    let cutoff = cosf(world.params.bots.fov_deg.to_radians() * 0.5);
    let distance = |d: &Device| (d.center - eye).length();
    world
        .tactics()
        .active(world.tick_count)
        .filter(|d| {
            d.kind != Gadget::Veil
                && d.team != player.team
                && distance(d) <= 9.0
                && heading.dot((d.center - eye).normalized()) >= cutoff
                && world.sight(eye, d.center)
        })
        .min_by(|a, b| distance(a).total_cmp(&distance(b)))
}

/// Seeded per bot and round, so habits vary without depending on hidden state.
fn habit(world: &World, slot: u8) -> u32 {
    hash32(
        world.seed ^ 0x7ac7,
        slot,
        u32::from(world.round.number) << 8,
    )
}

/// Something worth shooting without an enemy in view.
fn target_point(
    world: &World,
    player: &PlayerState,
    slot: u8,
    memory: &BotMemory,
    difficulty: &DifficultyParams,
    threat: Option<&Device>,
) -> Option<Vec3> {
    let tactics = world.tactics();
    if !tactics.enabled() {
        return None;
    }
    let tick = world.tick_count;
    let heard = memory.contact.map(|(pos, at)| (pos, tick.wrapping_sub(at)));
    // Most bots break a sensor they have had time to recognize. The rest sneak by.
    let reaction = (u32::from(difficulty.reaction_ms) * HZ).div_ceil(1000);
    if let Some(anchor) = threat.filter(|_| {
        memory.noticed.is_some_and(|ticks| ticks > reaction)
            && heard.is_none_or(|(_, age)| age > HZ)
            && u32::from(world.round.ticks_left) > 12 * HZ
            && habit(world, slot) >> 24 < 180
    }) {
        return Some(anchor.center);
    }
    // A defuse heard inside smoke draws fire at the bomb, never at its unseen user.
    let bomb = world.round.bomb.position;
    let defuse_heard = world.round.phase == Phase::BombPlanted
        && player.team == Team::Atk
        && heard.is_some_and(|(pos, age)| age < 6 * HZ && (pos - bomb).length() < 1.6);
    if !defuse_heard {
        return None;
    }
    let mut rng = Pcg32::new(hash32(
        world.seed,
        slot,
        u32::from(player.loadout.shot_counter),
    ));
    let mut scatter = || (rng.unit() * 2.0 - 1.0) * 1.1;
    let point = bomb + Vec3::new(scatter(), 1.0, scatter());
    let eye = player.eye(&world.params.movement);
    (world.los(eye, point) && tactics.obscured(eye, point, tick)).then_some(point)
}

/// Picks a gadget and the view angles to throw it with. Inputs are the bot's own
/// contacts, its team's plan, map knowledge and the public planted bomb.
fn utility(
    world: &World,
    player: &PlayerState,
    slot: u8,
    memory: &BotMemory,
    level: u8,
    settled: Option<f32>,
) -> Option<(Gadget, [f32; 2])> {
    let tactics = world.tactics();
    let tick = world.tick_count;
    if !tactics.enabled()
        || player.prev_buttons & (SCAN | VEIL | ANCHOR) != 0
        // Teammates layer gadgets instead of spending them together.
        || tactics
            .devices()
            .iter()
            .any(|d| d.team == player.team && tick.wrapping_sub(d.tick) < 2 * HZ)
    {
        return None;
    }
    // Out of 256, rolled once per gadget and round.
    let chance = match level {
        0 => 100,
        2 => 240,
        _ => 200,
    };
    let habit = habit(world, slot);
    let wants = |kind: Gadget| {
        tactics.available(slot, kind) && (habit >> (8 * kind as u32)) & 0xff < chance
    };
    let eye = player.eye(&world.params.movement);
    let distance = |point: Vec3| (point - player.position).horizontal().length();
    // Only throw when the device would really come to rest near the point.
    let throw = |kind: Gadget, point: Vec3, slack: f32| {
        let (yaw, pitch) = angles(point - eye);
        let center = kind.place(&world.map, eye, quantize_yaw(yaw), quantize_pitch(pitch))?;
        ((center - point).horizontal().length() <= slack).then_some((kind, [yaw, pitch]))
    };
    let contact = memory
        .contact
        .filter(|&(pos, at)| {
            tick.wrapping_sub(at) < 3 * HZ / 2 && (3.5..=14.0).contains(&distance(pos))
        })
        .map(|(pos, _)| pos);

    let elapsed = ((world.params.round.live_sec * HZ as f32) as u32)
        .saturating_sub(u32::from(world.round.ticks_left));
    let ready = world.round.phase == Phase::BombPlanted || elapsed > HZ * (3 + (habit >> 28) % 5);
    if let Some(heading) = settled.filter(|_| contact.is_none() && ready && wants(Gadget::Anchor)) {
        if Gadget::Anchor
            .place(&world.map, eye, quantize_yaw(heading), 0)
            .is_some()
        {
            return Some((Gadget::Anchor, [heading, 0.0]));
        }
    }
    if let Some(pos) = contact.filter(|_| wants(Gadget::Scan)) {
        let found = throw(Gadget::Scan, pos, 5.0);
        if found.is_some() {
            return found;
        }
    }
    let bomb = &world.round.bomb;
    if world.round.phase == Phase::BombPlanted {
        if player.team == Team::Atk {
            return None;
        }
        // Let the escort scan while the first player screens the defuse.
        if wants(Gadget::Veil) && closest_defender(world) == Some(slot) {
            return (distance(bomb.position) <= 3.5)
                .then(|| throw(Gadget::Veil, bomb.position, 1.5))
                .flatten();
        }
        return (wants(Gadget::Scan) && (4.0..=14.0).contains(&distance(bomb.position)))
            .then(|| throw(Gadget::Scan, bomb.position, 5.0))
            .flatten();
    }
    if player.team == Team::Def {
        // Smoke rolling out in view announces an entry: look for who follows it.
        let heading = forward(yaw_radians(player.yaw), pitch_radians(player.pitch));
        let screen = tactics.active(tick).find(|d| {
            d.kind == Gadget::Veil
                && d.team != player.team
                && (d.center - eye).normalized().dot(heading) > 0.5
                && world.los(eye, d.center)
        });
        if let Some(screen) = screen.filter(|_| wants(Gadget::Scan)) {
            let found = throw(Gadget::Scan, screen.center.horizontal(), 5.0);
            if found.is_some() {
                return found;
            }
        }
        // Smoke off a push heard at the choke.
        return contact
            .filter(|&pos| wants(Gadget::Veil) && habit >> 24 & 1 == 0 && distance(pos) >= 5.0)
            .and_then(|pos| throw(Gadget::Veil, pos, 3.0));
    }
    let site = attack_site(world);
    let posts = [site, 2].map(|index| world.map.defense.get(index).map(|post| post.position));
    // Half the time keep the scan for a contact instead of checking a post.
    if wants(Gadget::Scan) && habit >> 25 & 1 == 0 {
        let found = posts
            .into_iter()
            .flatten()
            .filter(|&post| (5.0..=14.0).contains(&distance(post)))
            .find_map(|post| throw(Gadget::Scan, post, 5.0));
        if found.is_some() {
            return found;
        }
    }
    if !wants(Gadget::Veil) {
        return None;
    }
    if bomb.carrier == Some(slot) {
        // Close the defenders' way back in before planting.
        let retake = world.map.waypoint(["a_back", "b_back"][site])?.position();
        return (distance(world.map.sites[site].center()) <= 8.0)
            .then(|| throw(Gadget::Veil, retake, 5.0))
            .flatten();
    }
    // Blind the usual site post for the entry.
    posts[0]
        .filter(|&post| (6.0..=12.0).contains(&distance(post)))
        .and_then(|post| throw(Gadget::Veil, post, 4.0))
}

fn team_plan(world: &World, team: Team) -> u32 {
    Pcg32::new(hash32(
        world.seed,
        1 + team as u8,
        u32::from(world.round.number),
    ))
    .next_u32()
}

fn attack_site(world: &World) -> usize {
    (team_plan(world, Team::Atk) & 1) as usize
}

/// Outside the blast zone, a lone defender may cover exits and keep a rifle
/// for the next buy. The alive counts are public, as are the bomb and score.
fn save_rifle(world: &World, player: &PlayerState) -> bool {
    let mut round = world.round; // Project the next buy on a copy.
    let params = &world.params;
    if player.loadout.primary != Some(RIFLE)
        || round.number == params.round.side_swap_after
        || round.scores[Team::Atk as usize] + 1 >= params.round.wins_required
        || (player.position - round.bomb.position).length() < params.bomb.blast_radius + 1.0
    {
        return false;
    }
    let economy = &params.economy;
    let loss = round.rewards(Team::Atk, economy)[Team::Def as usize];
    if player.money.saturating_add(loss)
        >= params.weapons[usize::from(RIFLE)]
            .price
            .saturating_add(economy.armor_price)
    {
        return false;
    }
    let mut alive = [0; 2];
    for p in world.players.iter().flatten().filter(|p| p.alive()) {
        alive[p.team as usize] += 1;
    }
    let [attackers, defenders] = alive;
    defenders == 1 && (attackers >= 3 || (attackers == 2 && player.hp <= 50))
}

fn objective<'a>(
    world: &'a World,
    player: &PlayerState,
    slot: u8,
    memory: &mut BotMemory,
    defusing: bool,
) -> Action<'a> {
    let bomb = &world.round.bomb;
    let defense = |index: usize| world.map.defense.get(index);
    if world.round.phase == Phase::BombPlanted {
        let site = usize::from(world.map.sites[1].contains(bomb.position));
        let seconds_left = f32::from(world.round.ticks_left) / HZ as f32;
        if defusing {
            if save_rifle(world, player) {
                let exit = if player.position.z < -10.0 {
                    "def_spawn"
                } else {
                    "mid_x"
                };
                if let Some(w) = world.map.waypoint(exit) {
                    return Action::Hold(w.position(), angles(bomb.position - w.position()).0);
                }
            }
            return approach_bomb(world, player);
        }
        // Leave by separate lanes once a fresh defuse would be too late.
        // A recent noise may mean someone is already on the bomb.
        if player.team == Team::Atk
            && seconds_left < world.params.bomb.defuse_sec
            && memory.contact.is_none_or(|(_, at)| {
                world.tick_count.wrapping_sub(at) as f32
                    > (world.params.bomb.defuse_sec + 1.0) * HZ as f32
            })
        {
            let exit = match player.spawn_index % 3 {
                0 => ["long_s", "tunnel_s"][site],
                1 => "def_spawn",
                _ => "mid_x",
            };
            if let Some(w) = world.map.waypoint(exit) {
                return Action::Hold(w.position(), angles(bomb.position - w.position()).0);
            }
        }
        // Split the crossfire between entry, bomb site and the CT approach.
        let guard = match (player.team, player.spawn_index % 3) {
            (Team::Atk, 1) => ["a_back", "b_back"],
            (Team::Atk, 0) | (Team::Def, 1) => ["a_gate_n", "b_entry"],
            (Team::Def, 2) => ["short_e", "win_w"],
            _ => ["a_site", "b_site"],
        }[site];
        return world
            .map
            .waypoint(guard)
            .map_or(Action::Advance(bomb.position), |point| {
                let position = point.position();
                Action::Hold(position, angles(bomb.position - position).0)
            });
    }
    let plan = team_plan(world, player.team);
    if player.team == Team::Def {
        let post = (usize::from(player.spawn_index) + (plan >> 8) as usize) % 3;
        let contact = memory
            .contact
            .filter(|&(_, t)| world.tick_count.wrapping_sub(t) < 12 * HZ)
            .map(|(pos, _)| pos);
        // Rotate on actual contact in a side lane, never on the attackers' plan
        // or the carried bomb's position. Mid cuts off the connector.
        if let Some(pos) = contact.filter(|p| p.x.abs() > 12.0) {
            let side = usize::from(pos.x < 0.0);
            if post != side {
                let route = if post == 2 {
                    ["short_e", "win_w"]
                } else {
                    ["a_back", "b_back"]
                };
                if let Some(w) = world.map.waypoint(route[side]) {
                    return Action::Hold(w.position(), angles(pos - w.position()).0);
                }
            }
        }
        if let Some(guard) = defense(post) {
            if world.round.ticks_left > 22 * HZ as u16 {
                // Take an off-angle behind the gate, the B crates or the mid arch.
                // Vary the position so repeat entries cannot pre-aim a single spot.
                let deep = plan & (1 << post) != 0;
                let (entry, offset) = match post {
                    0 => (
                        "a_gate_n",
                        Vec3::new(if deep { -4.5 } else { -3.5 }, 0.0, 0.75),
                    ),
                    1 => (
                        "b_entry",
                        Vec3::new(if deep { 5.5 } else { 4.5 }, 0.0, -8.5),
                    ),
                    _ => (
                        "mid_x",
                        Vec3::new(-1.5, 0.0, if deep { -9.0 } else { -8.0 }),
                    ),
                };
                if let Some(w) = world.map.waypoint(entry) {
                    let position = w.position() + offset;
                    let m = &world.params.movement;
                    if world.map.can_occupy(position, m.half_width, m.height) {
                        return Action::Hold(position, angles(w.position() - position).0);
                    }
                }
                return Action::Hold(guard.position, guard.yaw_deg.to_radians());
            }
        }
        let sweep = ["lobby_e", "lobby_w", "atk_spawn"][post];
        let goal = contact.or_else(|| world.map.waypoint(sweep).map(|w| w.position()));
        return Action::Advance(goal.unwrap_or(player.position));
    }
    if memory.retriever == Some(slot) {
        memory.passed_lane = true;
        return approach_bomb(world, player);
    }
    let site_index = attack_site(world);
    if !memory.passed_lane {
        // Vary the mid player and occasionally send a second through mid.
        let role = (u32::from(player.spawn_index) + (plan >> 1)) % 3;
        let lane = if role == 0 || (role == 1 && plan & 0x30 == 0) {
            "mid_x"
        } else {
            ["a_gate_n", "b_entry"][site_index]
        };
        if let Some(lane) = world.map.waypoint(lane) {
            if (lane.position() - player.position).length() > 0.55 {
                return Action::Advance(lane.position());
            }
        }
        memory.passed_lane = true;
    }
    let site = &world.map.sites[site_index];
    let goal = world
        .map
        .waypoint(&site.waypoint)
        .map_or(site.center(), |w| w.position());
    let goal = spread(world, goal, player.spawn_index);
    let attack_yaw = defense(site_index).map_or(0.0, |point| point.yaw_deg.to_radians() + PI);
    Action::Hold(goal, attack_yaw)
}

/// Gives each of a team its own place around a shared position.
fn spread(world: &World, center: Vec3, index: u8) -> Vec3 {
    let movement = &world.params.movement;
    let side = match index % 3 {
        1 => 1.0,
        2 => -1.0,
        _ => return center,
    };
    [Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0)]
        .into_iter()
        .map(|axis| center + axis * side)
        .find(|&post| {
            world
                .map
                .walkable_segment(center, post, movement.half_width, movement.height)
        })
        .unwrap_or(center)
}

/// A bomb lying in the open is walked onto. One on or against a crate needs a
/// place beside it that satisfies the same range and sight rules as any player.
fn approach_bomb<'a>(world: &World, player: &PlayerState) -> Action<'a> {
    let map = &world.map;
    let movement = &world.params.movement;
    let width = movement.half_width;
    let bomb = world.round.bomb.position;
    let floor = bomb.horizontal();
    if map.can_occupy(floor, width - 0.001, movement.height) {
        return Action::Advance(bomb);
    }
    let planted = world.round.bomb.state == BombState::Planted;
    let high = !planted && bomb.y > 0.0;
    if high && player.position.y > 0.0 {
        return Action::Climb;
    }
    let from = player.position.horizontal();
    let range = if planted {
        world.params.bomb.defuse_radius
    } else {
        world.params.bomb.pickup_radius
    };
    let usable = |spot: Vec3| {
        let eye = spot + Vec3::new(0.0, movement.eye, 0.0);
        high || (spot - bomb).length() < range
            && (!planted || map.los(eye, bomb + Vec3::new(0.0, 0.10, 0.0)))
    };
    let hull = Aabb::player(floor, width, movement.height);
    let gap = width + 0.02;
    let mut sides = Vec::new();
    let mut corners = Vec::new();
    for Aabb { min, max } in map.solids.iter().map(|solid| solid.bounds) {
        if !(Aabb { min, max }).overlaps(hull) {
            continue;
        }
        let [west, east] = [min.x - gap, max.x + gap];
        let [north, south] = [min.z - gap, max.z + gap];
        sides.extend([west, east].map(|x| Vec3::new(x, 0.0, floor.z)));
        sides.extend([north, south].map(|z| Vec3::new(floor.x, 0.0, z)));
        corners.extend([west, east].map(|x| Vec3::new(x, 0.0, north)));
        corners.extend([west, east].map(|x| Vec3::new(x, 0.0, south)));
    }
    sides.retain(|&spot| map.can_occupy(spot, width, movement.height) && usable(spot));
    corners.retain(|&corner| {
        sides
            .iter()
            .any(|&side| walkable(world, corner, side, side))
    });
    let nearest = |spots: &[Vec3], to: Vec3, reachable: &dyn Fn(Vec3) -> bool| {
        spots
            .iter()
            .copied()
            .filter(|&spot| reachable(spot))
            .min_by(|a, b| (*a - to).length().total_cmp(&(*b - to).length()))
    };
    let direct = |spot: Vec3| walkable(world, from, spot, spot);
    let routed = |spot: Vec3| {
        map.waypoints
            .iter()
            .any(|w| walkable(world, w.position(), spot, spot))
    };
    let side = nearest(&sides, from, &direct);
    if high && side.is_some_and(|spot| (spot - from).length() <= 0.1) {
        return Action::Climb;
    }
    // Out of view, rank by the bomb so the choice holds while approaching. A
    // side no waypoint overlooks is entered around the corner.
    side.or_else(|| nearest(&sides, floor, &routed))
        .or_else(|| nearest(&corners, from, &direct))
        .or_else(|| nearest(&corners, floor, &routed))
        .map_or(Action::Advance(bomb), Action::Reach)
}

fn closest_defender(world: &World) -> Option<u8> {
    if let Some(slot) = world
        .round
        .bomb
        .defuser
        .filter(|&slot| world.can_defuse(slot))
    {
        return Some(slot);
    }
    closest_bot(world, Team::Def)
}

fn closest_bot(world: &World, team: Team) -> Option<u8> {
    world
        .players
        .iter()
        .enumerate()
        .filter_map(|(i, p)| {
            p.as_ref()
                .filter(|p| p.alive() && p.team == team && p.kind == SlotKind::Bot)
                .map(|p| (i as u8, (p.position - world.round.bomb.position).length()))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(i, _)| i)
}

/// Dropped bombs and melee targets can be flush with a wall. Allow contact
/// at the destination but keep a steering margin between waypoints.
fn walkable(world: &World, a: Vec3, b: Vec3, goal: Vec3) -> bool {
    let movement = &world.params.movement;
    let margin = if a == goal || b == goal {
        -0.001
    } else {
        0.015
    };
    world
        .map
        .walkable_segment(a, b, movement.half_width + margin, movement.height)
}

fn navigate(world: &World, from: Vec3, goal: Vec3, memory: &mut BotMemory) -> Option<Vec3> {
    let map = &world.map;
    let movement = &world.params.movement;
    let raised = from.y > 0.0;
    let from = from.horizontal();
    let goal = goal.horizontal();
    let walkable = |a, b| walkable(world, a, b, goal);
    const REPLAN: u32 = HZ / 3;
    if memory
        .destination
        .is_none_or(|old| (goal - old).length() > 0.25)
        || world.tick_count.wrapping_sub(memory.routed_at) >= REPLAN
    {
        memory.destination = Some(goal);
        memory.routed_at = world.tick_count;
        memory.route.clear();
        if walkable(from, goal) {
            memory.route.push(goal);
        } else {
            let nearest = |pos: Vec3| {
                map.waypoints
                    .iter()
                    .filter(|w| walkable(pos, w.position()))
                    .min_by(|a, b| {
                        (pos - a.position())
                            .length()
                            .total_cmp(&(pos - b.position()).length())
                    })
            };
            if let (Some(start), Some(end)) = (nearest(from), nearest(goal)) {
                if let Some(path) = map.path(&start.id, &end.id) {
                    memory.route.extend(path.into_iter().map(|w| w.position()));
                    memory.route.push(goal);
                }
            }
            if memory.route.is_empty() {
                // A bot can be deflected against a wall while braking. Step back
                // into traversable space using ordinary movement.
                let step_out = |directions: [[f32; 2]; 4], step: f32| {
                    directions
                        .into_iter()
                        .map(|[x, z]| from + Vec3::new(x, 0.0, z) * step)
                        .filter(|&pos| {
                            map.can_occupy(pos, movement.half_width + 0.03, movement.height)
                        })
                        .min_by(|a, b| (goal - *a).length().total_cmp(&(goal - *b).length()))
                };
                const SIDES: [[f32; 2]; 4] = [[1.0, 0.0], [-1.0, 0.0], [0.0, 1.0], [0.0, -1.0]];
                const CORNERS: [[f32; 2]; 4] = [[1.0, 1.0], [1.0, -1.0], [-1.0, 1.0], [-1.0, -1.0]];
                let nearest_exit = step_out(SIDES, 0.65)
                    // Both sides of an inside corner touch the bot.
                    .or_else(|| step_out(CORNERS, 0.65))
                    // The middle of a crate is farther from its edge.
                    .or_else(|| step_out(SIDES, 1.4).filter(|_| raised));
                memory.route.extend(nearest_exit);
                memory.routed_at = world.tick_count.wrapping_sub(REPLAN - 8);
            } else {
                let skip = memory
                    .route
                    .iter()
                    .rposition(|&to| walkable(from, to))
                    .unwrap_or(0);
                memory.route.drain(..skip);
            }
        }
    }
    if memory.route.len() > 1 && (memory.route[0] - from).length() < 0.27 {
        memory.route.remove(0);
    }
    memory.route.first().copied()
}

fn steer(delta: Vec3, yaw: f32) -> u16 {
    let delta = delta.normalized();
    let ahead = delta.dot(forward(yaw, 0.0));
    let right = delta.dot(forward(yaw - PI * 0.5, 0.0));
    let mut buttons = 0;
    if ahead > 0.38 {
        buttons |= FORWARD;
    }
    if ahead < -0.38 {
        buttons |= BACK;
    }
    if right > 0.38 {
        buttons |= RIGHT;
    }
    if right < -0.38 {
        buttons |= LEFT;
    }
    buttons
}

fn angles(delta: Vec3) -> (f32, f32) {
    (
        atan2f(-delta.x, -delta.z),
        atan2f(delta.y, delta.horizontal().length()),
    )
}

fn wrap(angle: f32) -> f32 {
    (angle + PI).rem_euclid(TAU) - PI
}

fn aim_at(
    cmd: &mut InputCmd,
    [yaw, pitch]: [f32; 2],
    [target_yaw, target_pitch]: [f32; 2],
    turn: f32,
) {
    cmd.yaw = quantize_yaw(yaw + wrap(target_yaw - yaw).clamp(-turn, turn));
    cmd.pitch = quantize_pitch(pitch + (target_pitch - pitch).clamp(-turn, turn));
}
