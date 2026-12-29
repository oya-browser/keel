// Who walks where, and when. Plain data on one clock, so what is drawn never decides what happened.
import { DOOR, MEETS, SEATS, type Person, type Point, type Scene } from "./places";
import { MEET_MS, MOVING_LIMIT, SAY_BASE_MS, SAY_CHAR_MS, SAY_MAX_MS, STAGGER_MS, WALK_SPEED } from "./constants";

export interface Walk { kind: "walk"; path: Point[]; start: number; end: number }
/** `by` is who does the talking; the other listens. */
export interface Meet { kind: "meet"; spot: 0 | 1; by: "lead" | "helper"; start: number; end: number }
/** Standing somewhere of their own accord, in free time. */
export interface Pause { kind: "pause"; at: Point; face: number; pose: "talk" | "listen" | "laugh" | "drink" | "phone" | "stretch" | "cheer" | "hooray" | "dance" | "silly"; start: number; end: number }
export type Step = Walk | Meet | Pause;
export interface Actor { person: Person; steps: Step[] }
/** `who` is a person's id, or "main" for the lead. */
export interface Bubble { who: string; name: string; text: string; start: number; end: number }
export interface Direction { scene: Scene; actors: Actor[]; bubbles: Bubble[]; party?: { start: number; end: number } }
/** What one person is doing at a moment: somewhere on a walk, in a conversation, at their place, or not in yet. */
export type Doing = { kind: "walk"; walk: Walk; at: number } | { kind: "meet"; meet: Meet } | { kind: "pause"; pause: Pause } | { kind: "seat" } | { kind: "away" };

const ms = (path: Point[]) => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.z - path[i].z), 0) / WALK_SPEED * 1000;
const readFor = (text: string) => Math.min(SAY_MAX_MS, SAY_BASE_MS + text.length * SAY_CHAR_MS);
/** When everything already due to be said has been, since only one person speaks at a time. */
const silence = (bubbles: Bubble[]) => Math.max(0, ...bubbles.map((bubble) => bubble.end));
const last = (actor: Actor) => actor.steps.at(-1)?.end ?? 0;

export function doing(actor: Actor, now: number): Doing {
  for (const step of actor.steps) {
    // Before a first walk in from the door there is nobody to draw yet; before any other, they are at their place.
    if (now < step.start) return step.kind === "walk" && step.path[0] === DOOR ? { kind: "away" } : { kind: "seat" };
    if (now < step.end) return step.kind === "walk" ? { kind: "walk", walk: step, at: (now - step.start) / (step.end - step.start) } : step.kind === "pause" ? { kind: "pause", pause: step } : { kind: "meet", meet: step };
  }
  return { kind: "seat" };
}

/** When the spot beside the lead is next free, and nobody else is just setting off. */
function slot(actors: Actor[], spot: 0 | 1, now: number, walk: number): number {
  const steps = actors.flatMap((actor) => actor.steps);
  const free = Math.max(0, ...steps.map((step) => step.kind === "meet" && step.spot === spot ? step.end : 0));
  let start = Math.max(now, free - walk);
  for (const other of steps.filter((step) => step.kind === "walk").sort((a, b) => a.start - b.start)) if (Math.abs(other.start - start) < STAGGER_MS) start = other.start + STAGGER_MS;
  return start;
}

/** There, a word with the lead, and to their place: in from the door, or up from it to report. */
function visit(actors: Actor[], person: Person, by: Meet["by"], now: number, talk: number, quiet = 0): Step[] {
  const seat = SEATS[person.seat], meet = MEETS[seat.meet], here = { x: meet.x, z: meet.z }, place = { x: seat.x, z: seat.z };
  const there = by === "lead" ? [DOOR, ...meet.via, here] : [place, ...[...seat.via].reverse(), here], back = [here, ...seat.via, place];
  const walk = ms(there), start = slot(actors, seat.meet, Math.max(now, quiet - walk), walk), met = start + walk, left = met + talk;
  return [{ kind: "walk", path: there, start, end: met }, { kind: "meet", spot: seat.meet, by, start: met, end: left }, { kind: "walk", path: back, start: left, end: left + ms(back) }];
}

const live = (person: Person) => person.state === "working" || person.state === "waiting";

/** The next direction. `still` puts everyone in place without replaying how they got there: on opening,
 *  on switching lanes, after a gap in the connection, and always when motion is reduced. */
export function direct(before: Direction | undefined, scene: Scene, now: number, { still = false, asked = {} }: { still?: boolean; asked?: Record<string, string | undefined> } = {}): Direction {
  const same = before?.scene.turn === scene.turn, bubbles = same ? before.bubbles.filter((bubble) => bubble.end > now) : [];
  // Stillness is about walking: words somebody is in the middle of reading stay.
  if (still || !before || !same) return { scene, actors: scene.people.map((person) => ({ person, steps: [] })), bubbles };
  const actors: Actor[] = [];
  const known = new Map(before.actors.map((actor) => [actor.person.id, actor]));
  const all = () => [...actors, ...scene.people.slice(actors.length).flatMap((person) => known.get(person.id) ?? [])];
  for (const person of scene.people) {
    const was = known.get(person.id), steps = was && was.person.seat === person.seat ? was.steps.filter((step) => step.end > now) : [];
    const busy = all().filter((actor) => actor.person.id !== person.id && last(actor) > now).length >= MOVING_LIMIT;
    if (!was && live(person) && !busy) {
      const ask = asked[person.id], arriving = visit(all(), person, "lead", now, ask ? readFor(ask) : MEET_MS, ask ? silence(bubbles) : 0);
      steps.push(...arriving);
      if (ask) bubbles.push({ who: "main", name: scene.lead?.role ?? "Agent", text: ask, start: arriving[1].start, end: arriving[1].end });
    } else if (was && live(was.person) && person.state === "done" && !busy) steps.push(...visit(all().filter((actor) => actor.person.id !== person.id), person, "helper", Math.max(now, last({ person, steps })), MEET_MS));
    actors.push({ person, steps });
  }
  return { scene, actors, bubbles, party: before.party };
}

/** A helper's own words, said to the lead if it is still on its way there, or from where it is. */
export function speak(direction: Direction, who: string, text: string, now: number): Direction {
  const actor = direction.actors.find((other) => other.person.id === who);
  if (!actor) return direction;
  const quiet = silence(direction.bubbles), hold = readFor(text);
  const meet = actor.steps.find((step): step is Meet => step.kind === "meet" && step.by === "helper" && step.end > now);
  const start = Math.max(now, meet?.start ?? 0, quiet), end = start + hold, booked = direction.actors.flatMap((other) => other === actor ? [] : other.steps).flatMap((step) => step.kind === "meet" && step.spot === meet?.spot && step.start >= meet.end ? [step.start] : []), next = Math.min(...booked);
  // Never into the next person's turn at that spot: the rest is said on the way back.
  const later = meet ? Math.max(0, Math.min(end, next) - meet.end) : 0;
  const steps = !meet ? actor.steps : actor.steps.map((step) => step === meet ? { ...step, end: step.end + later } : step.start >= meet.end ? { ...step, start: step.start + later, end: step.end + later } : step);
  return { ...direction, actors: direction.actors.map((other) => other === actor ? { ...actor, steps } : other), bubbles: [...direction.bubbles, { who, name: actor.person.role, text, start, end }] };
}

export const bubbleAt = (direction: Direction, now: number): Bubble | undefined => direction.bubbles.find((bubble) => now >= bubble.start && now < bubble.end);
/** Whether anything is on its way, which is what the picture's frame rate follows. */
export const moving = (direction: Direction, now: number): boolean => direction.actors.some((actor) => last(actor) > now);
