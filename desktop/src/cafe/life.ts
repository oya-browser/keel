// What people do with their free time: coffee, a chat, a dance. Only those with nothing left to do,
// so nobody is ever shown idling while their agent works.
import type { Actor, Direction, Pause, Step, Walk } from "./director";
import { MEETS, SEATS, type Person, type Point } from "./places";
import { CHAT_MS, CHEER_MS, COFFEE_MS, DANCE_MS, LAUGH_MS, OUT_LIMIT, WALK_SPEED } from "./constants";

type Side = 0 | 1;
/** In front of the tables, right and left, for two people each. */
const SPOTS: Record<Side, [Point, Point]> = { 0: [{ x: 1, z: 0.4 }, { x: 1.85, z: 0.4 }], 1: [{ x: -2.45, z: 0.45 }, { x: -1.6, z: 0.45 }] };
const HUB: Record<Side, Point> = { 0: { x: 0.75, z: -0.1 }, 1: { x: -2, z: 0.05 } }, BETWEEN: Point = { x: -0.55, z: 0.35 }, COFFEE: Point = { x: 3.25, z: -1.62 }, BEHIND = -1.6, FACING = 1.15;

const live = (person: Person) => person.state === "working" || person.state === "waiting" || person.state === "reconnecting";
const free = (actor: Actor, now: number) => !live(actor.person) && (actor.steps.at(-1)?.end ?? 0) <= now;
const seatOf = (actor: Actor) => SEATS[actor.person.seat];
const stand = ({ x, z }: Point): Point => ({ x, z });
const lasting = (path: Point[]) => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.z - path[i].z), 0) / WALK_SPEED * 1000;
const walk = (path: Point[], start: number): Walk => ({ kind: "walk", path, start, end: start + lasting(path) });
const pause = (at: Point, face: number, pose: Pause["pose"], start: number, ms: number): Pause => ({ kind: "pause", at, face, pose, start, end: start + ms });

/** From someone's place to the open floor on either side, round the furniture. */
function way(actor: Actor, side: Side): Point[] {
  const seat = seatOf(actor), meet = MEETS[seat.meet], out = [stand(seat), ...[...seat.via].reverse(), ...(seat.sits ? [] : [stand(meet)]), HUB[seat.meet]];
  return seat.meet === side ? out : [...out, BETWEEN, HUB[side]];
}
function toCoffee(actor: Actor): Point[] {
  const seat = seatOf(actor);
  return seat.meet === 0 ? [stand(seat), { x: seat.x, z: BEHIND }, COFFEE] : [...way(actor, 0), stand(MEETS[0]), { x: 1.5, z: BEHIND }, COFFEE];
}
/** There, what they do there, and back the same way. */
function outing(path: Point[], now: number, doing: (from: number) => Pause[]): Step[] {
  const there = walk(path, now), stay = doing(there.end), left = stay.at(-1)!.end;
  return [there, ...stay, walk([...path].reverse(), left)];
}
const taken = (direction: Direction, at: Point, now: number) => direction.actors.some((actor) => actor.steps.some((step) => step.kind === "pause" && step.at === at && step.end > now));
const give = (direction: Direction, plans: Map<Actor, Step[]>): Direction => ({ ...direction, actors: direction.actors.map((actor) => plans.has(actor) ? { ...actor, steps: plans.get(actor)! } : actor) });

/** Two people meet, each tells something, and both laugh. */
function chat(direction: Direction, a: Actor, b: Actor, now: number): Direction | undefined {
  const side = seatOf(a).meet, [left, right] = SPOTS[side]; if (taken(direction, left, now) || taken(direction, right, now)) return;
  const paths = [[...way(a, side), left], [...way(b, side), right]], met = now + Math.max(...paths.map(lasting));
  const talk = (at: Point, face: number, first: boolean) => (from: number) => [pause(at, face, "listen", from, met - from), pause(at, face, first ? "talk" : "listen", met, CHAT_MS), pause(at, face, first ? "listen" : "talk", met + CHAT_MS, CHAT_MS), pause(at, face, "laugh", met + 2 * CHAT_MS, LAUGH_MS)];
  return give(direction, new Map([[a, outing(paths[0], now, talk(left, FACING, true))], [b, outing(paths[1], now, talk(right, -FACING, false))]]));
}

/** Perhaps sends someone off to do something. `random` is passed in so a test can choose. */
export function enliven(direction: Direction, now: number, random: () => number): Direction {
  const idle = direction.actors.filter((actor) => free(actor, now)), out = direction.actors.filter((actor) => !live(actor.person)).length - idle.length;
  if (!idle.length || out >= OUT_LIMIT) return direction;
  const one = idle[Math.floor(random() * idle.length)], other = idle.filter((actor) => actor !== one)[Math.floor(random() * (idle.length - 1))], what = random();
  if (what < 0.45 && other) { const met = chat(direction, one, other, now); if (met) return met; }
  if (what < 0.72 && !taken(direction, COFFEE, now)) return give(direction, new Map([[one, outing(toCoffee(one), now, (from) => [pause(COFFEE, 0.2, "drink", from, COFFEE_MS)])]]));
  const side = seatOf(one).meet, spot = SPOTS[side][0];
  if (what < 0.86 && !taken(direction, spot, now) && !taken(direction, SPOTS[side][1], now)) return give(direction, new Map([[one, outing([...way(one, side), spot], now, (from) => [pause(spot, 0, "silly", from, DANCE_MS)])]]));
  const seat = seatOf(one); if (seat.sits) return direction;
  return give(direction, new Map([[one, [pause(stand(seat), seat.face, what < 0.93 ? "phone" : "stretch", now, CHAT_MS)]]]));
}

/** Everybody who can gets up and dances: the job went well. */
export function celebrate(direction: Direction, now: number): Direction {
  const plans = new Map<Actor, Step[]>();
  direction.actors.filter((actor) => free(actor, now)).forEach((actor, i) => {
    const seat = seatOf(actor), up = seat.sits ? seat.via.at(-1)! : stand(seat), dance = (from: number) => [pause(up, 0, i % 2 ? "cheer" : "hooray", from, CHEER_MS), pause(up, 0, i % 3 ? "dance" : "silly", from + CHEER_MS, DANCE_MS)];
    plans.set(actor, seat.sits ? outing([stand(seat), up], now, dance) : dance(now));
  });
  return { ...give(direction, plans), party: { start: now, end: now + CHEER_MS + DANCE_MS } };
}
export const partying = (direction: Direction, now: number) => !!direction.party && now < direction.party.end;
