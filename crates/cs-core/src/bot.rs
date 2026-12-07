use std::f32::consts::{PI, TAU};

use serde::Serialize;

use crate::{
    math::{
        atan2f, cosf, forward, hash32, pitch_radians, quantize_pitch, quantize_yaw, yaw_radians,
        Pcg32, Vec3, DT, HZ,
    },
    player::{
        InputCmd, PlayerState, SlotKind, BACK, FIRE, FORWARD, LEFT, RELOAD, RIGHT, SCOPE, USE, WALK,
    },
    round::{BombState, Phase, Team},
    weapon,
    world::{World, ARMOR_ITEM},
};

const SMG: u8 = 2;
const RIFLE: u8 = 3;

#[derive(Default, Serialize)]
pub struct BotMemory {
    target: Option<u8>,
    acquired: u32,
    heard: Option<(Vec3, u32)>,
    route: Vec<Vec3>,
    destination: Option<Vec3>,
    routed_at: u32,
    passed_lane: bool,
    hold_until: u32,
    burst_left: u8,
    shot: Option<u16>,
    bought: bool,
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
enum Action {
    Advance(Vec3),
    Hold(Vec3, f32),
    Engage(u8),
    Plant,
    Defuse,
    Reload,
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
    let difficulty = match (
        world.round.number <= settings.warmup_rounds,
        player.difficulty,
    ) {
        (true, _) | (_, 0) => &settings.easy,
        (_, 2) => &settings.hard,
        _ => &settings.normal,
    };
    let movement = &params.movement;
    let eye = player.eye(movement);
    let yaw = yaw_radians(player.yaw);
    let pitch = pitch_radians(player.pitch);
    let period = u32::from(settings.perception_ticks).max(1);
    let action_enemy = |target: &PlayerState| target.alive() && target.team != player.team;
    if tick.wrapping_add(u32::from(slot)).is_multiple_of(period) {
        let heading = forward(yaw, pitch);
        let cutoff = cosf(settings.fov_deg.to_radians() * 0.5);
        let visible = world
            .players
            .iter()
            .enumerate()
            .filter_map(|(index, enemy)| {
                let enemy = enemy.as_ref().filter(|enemy| action_enemy(enemy))?;
                let spot = enemy.eye(movement);
                let delta = spot - eye;
                (heading.dot(delta.normalized()) >= cutoff && world.los(eye, spot))
                    .then_some((index as u8, delta.dot(delta)))
            })
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(index, _)| index);
        if visible != memory.target {
            memory.target = visible;
            memory.acquired = tick;
        }
        memory.heard = world
            .bot_noises()
            .rev()
            .find_map(|noise| {
                (noise.team != player.team
                    && (noise.position - player.position).length() <= noise.radius)
                    .then_some((noise.position, noise.tick))
            })
            .or(memory.heard);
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

    let defusing = world.round.phase == Phase::BombPlanted
        && player.team == Team::Def
        && closest_defender(world) == Some(slot);
    let action = if world.can_plant(slot) {
        Action::Plant
    } else if defusing && world.can_defuse(slot) {
        Action::Defuse
    } else if w.reload_left > 0 || (w.active != 0 && ammo.mag == 0 && ammo.reserve > 0) {
        Action::Reload
    } else if let Some(enemy) = memory.target.filter(|&enemy| {
        world.players[usize::from(enemy)]
            .as_ref()
            .is_some_and(action_enemy)
    }) {
        Action::Engage(enemy)
    } else {
        objective(world, player, slot, memory, defusing)
    };

    let turn = difficulty.turn_deg_per_sec.to_radians() * DT;
    match action {
        Action::Plant | Action::Defuse => cmd.buttons = USE,
        Action::Reload => {
            cmd.buttons = RELOAD;
            if let Some(target) = memory
                .target
                .and_then(|i| world.players[usize::from(i)].as_ref())
                .filter(|p| p.alive())
            {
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
        Action::Engage(enemy) => {
            let target = world.players[usize::from(enemy)]
                .as_ref()
                .expect("visible enemy");
            let mut rng = Pcg32::new(hash32(
                world.seed,
                slot,
                u32::from(w.shot_counter) ^ (u32::from(world.round.number) << 16),
            ));
            let prefer_head = rng.unit() < difficulty.head_aim_rate;
            let height = target.height(movement);
            let body = target.position + Vec3::new(0.0, height * 0.60, 0.0);
            let head = target.position + Vec3::new(0.0, height - params.combat.head_offset, 0.0);
            let aim = if prefer_head || !world.los(eye, body) {
                head
            } else {
                body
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
            let reacted = tick.wrapping_sub(memory.acquired)
                >= (u32::from(difficulty.reaction_ms) * HZ).div_ceil(1000);
            let aim_ready =
                wrap(target_yaw - yaw).abs() <= turn && (target_pitch - pitch).abs() <= turn;
            let still = player.grounded && player.velocity.horizontal().length() < 0.18;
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
                && world.los(eye, aim)
            {
                if w.active == RIFLE && memory.burst_left == 0 {
                    let span = u32::from(settings.burst_max) - u32::from(settings.burst_min) + 1;
                    memory.burst_left = settings.burst_min + (rng.next_u32() % span) as u8;
                }
                cmd.buttons |= FIRE;
            } else if w.active == 0 && (target.position - player.position).length() > 1.1 {
                cmd.buttons |= steer(target.position - player.position, yaw);
            }
        }
        Action::Advance(goal) | Action::Hold(goal, _) => {
            if (goal - player.position).horizontal().length() > 0.3 {
                if let Some(next) = navigate(world, player.position, goal, memory) {
                    let offset = (next - player.position).horizontal();
                    let look = angles(offset);
                    aim_at(&mut cmd, [yaw, pitch], [look.0, 0.0], turn);
                    cmd.buttons |= steer(offset, yaw_radians(cmd.yaw));
                    if offset.length() < 0.85 {
                        cmd.buttons |= WALK;
                    }
                }
            } else if let Action::Hold(_, heading) = action {
                let look = memory
                    .heard
                    .filter(|&(pos, at)| {
                        tick.wrapping_sub(at) < 2 * HZ && (pos - player.position).length() > 0.6
                    })
                    .map_or(heading, |(pos, _)| angles(pos - player.position).0);
                aim_at(&mut cmd, [yaw, pitch], [look, 0.0], turn);
            }
        }
    }
    cmd
}

fn objective(
    world: &World,
    player: &PlayerState,
    slot: u8,
    memory: &mut BotMemory,
    defusing: bool,
) -> Action {
    let site_index =
        (Pcg32::new(hash32(world.seed, 1, u32::from(world.round.number))).next_u32() & 1) as usize;
    let bomb = &world.round.bomb;
    let defense = |index: usize| world.map.defense.get(index);
    if world.round.phase == Phase::BombPlanted {
        if defusing {
            return Action::Advance(bomb.position);
        }
        let site = usize::from(world.map.sites[1].contains(bomb.position));
        let guard = if player.team == Team::Atk {
            if player.spawn_index == 1 {
                if site == 0 {
                    "a_back"
                } else {
                    "b_back"
                }
            } else if site == 0 {
                "a_gate_n"
            } else {
                "b_entry"
            }
        } else if player.spawn_index == 1 {
            if site == 0 {
                "a_gate_n"
            } else {
                "b_entry"
            }
        } else {
            if site == 0 {
                "a_site"
            } else {
                "b_site"
            }
        };
        return world
            .map
            .waypoint(guard)
            .map_or(Action::Advance(bomb.position), |point| {
                let position = point.position();
                Action::Hold(position, angles(bomb.position - position).0)
            });
    }
    if player.team == Team::Def {
        if let Some(guard) = defense(usize::from(player.spawn_index) % 3) {
            if player.spawn_index >= 3 || world.round.ticks_left > 22 * HZ as u16 {
                return Action::Hold(guard.position, guard.yaw_deg.to_radians());
            }
        }
        // Late in Live, sweep toward the latest audible contact, then the south lobby.
        let goal = memory
            .heard
            .filter(|&(_, t)| world.tick_count.wrapping_sub(t) < 8 * HZ)
            .map(|(pos, _)| pos)
            .or_else(|| world.map.waypoint("atk_spawn").map(|w| w.position()));
        return Action::Advance(goal.unwrap_or(player.position));
    }
    if bomb.state == BombState::Dropped
        && world
            .players
            .iter()
            .enumerate()
            .filter_map(|(i, p)| {
                p.as_ref()
                    .filter(|p| p.alive() && p.team == Team::Atk)
                    .map(|p| (i as u8, (p.position - bomb.position).length()))
            })
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .is_some_and(|(i, _)| i == slot)
    {
        return Action::Advance(bomb.position);
    }
    if !memory.passed_lane {
        let lane = if player.spawn_index == 1 {
            "mid_x"
        } else if site_index == 0 {
            "a_gate_n"
        } else {
            "b_entry"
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
    let attack_yaw = defense(site_index).map_or(0.0, |point| point.yaw_deg.to_radians() + PI);
    Action::Hold(goal, attack_yaw)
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
    world
        .players
        .iter()
        .enumerate()
        .filter_map(|(i, p)| {
            p.as_ref()
                .filter(|p| p.alive() && p.team == Team::Def && p.kind == SlotKind::Bot)
                .map(|p| (i as u8, (p.position - world.round.bomb.position).length()))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(i, _)| i)
}

fn navigate(world: &World, from: Vec3, goal: Vec3, memory: &mut BotMemory) -> Option<Vec3> {
    let map = &world.map;
    let movement = &world.params.movement;
    let from = from.horizontal();
    let goal = goal.horizontal();
    let walkable = |a, b| map.walkable_segment(a, b, movement.half_width + 0.015, movement.height);
    if memory.destination != Some(goal) || world.tick_count.wrapping_sub(memory.routed_at) >= HZ {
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
                let nearest_exit = [
                    Vec3::new(1.0, 0.0, 0.0),
                    Vec3::new(-1.0, 0.0, 0.0),
                    Vec3::new(0.0, 0.0, 1.0),
                    Vec3::new(0.0, 0.0, -1.0),
                ]
                .into_iter()
                .map(|dir| from + dir * 0.65)
                .filter(|&pos| map.can_occupy(pos, movement.half_width + 0.03, movement.height))
                .min_by(|a, b| (goal - *a).length().total_cmp(&(goal - *b).length()));
                memory.route.extend(nearest_exit);
                memory.routed_at = world.tick_count.wrapping_sub(HZ - 8);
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
