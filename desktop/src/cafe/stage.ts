// The café's one owner of the graphics card: opens it, draws a direction, and gives everything back.
import { CatmullRomCurve3, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Mesh } from "three";
import { loadArt, type Art } from "./art";
import { BAR_LOOK, Figure, LEAD_LOOK, LOOKS, type Pose } from "./people";
import { buildRoom, type Room } from "./room";
import { bubbleAt, doing, type Actor, type Direction, type Walk } from "./director";
import { LEAD, MEETS, SEATS } from "./places";
import { partying } from "./life";
import { City } from "./city";
import { Glow } from "./glow";
import { Hologram } from "./hologram";
import { Confetti, Robot, Screens } from "./extras";

export interface StageOptions { signal: AbortSignal; onProgress: (done: number) => void; onLost: () => void }
export interface Anchor { x: number; y: number }
export interface Stage3d {
  draw(direction: Direction, now: number, dt: number): void;
  /** Whose figure is under a point, in CSS pixels: a person's id, "main", "checks", "robot" or nobody. */
  pick(x: number, y: number): string | undefined;
  /** Just above someone's head, or nothing when they are not in the room. */
  anchor(id: string): Anchor | undefined;
  /** Where the pointer is over the picture, for the robot to come to; nothing when it has left. */
  point(at?: Anchor): void;
  /** The robot turns a somersault, and throws a little confetti. */
  poke(): void;
  /** Confetti over someone, or over the whole room. */
  toss(id?: string): void;
  readonly tossing: boolean;
  look(dx: number, dy: number): void; resize(width: number, height: number): void; cheaper(level: number): void; dispose(): void;
}

const WAIT: Partial<Record<string, Pose>> = { working: "work", failed: "sad", waiting: "wave" };
/** What the lead does between jobs, a while each. */
const FREE: Pose[] = ["idle", "drink", "idle", "phone", "stretch"], FREE_MS = 6500;
const YAW = 0.6, PITCH = 0.2, HALF_ROOM = 7, FAR = 10.6, HEAD = 0.3, FULL_RATIO = 1.5;
/** How much of the picture is given up to be close to people talking. */
const CLOSER = 0.22;
/** Metres back: a wide pane moves in until the seats fill it, a tall one moves away. */
const NEAR = 8.3, CLOSEST = 7, TALL = 13.3, SEATS_WIDE = 18.5;
/** A band wider than the seats is filled by a longer lens, down to this many metres of height: head to knee, and a name. */
const LENS = 32, LEAST_HIGH = 2.55, SEATS_SPAN = 10.8;
/** Software drawing is a slideshow that also takes the processor, so it counts as none. */
const SOFTWARE = /llvmpipe|swiftshader|software|basic render/i;

export function graphics(canvas: HTMLCanvasElement): WebGLRenderer | undefined {
  try {
    const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" }), gl = renderer.getContext(), info = gl.getExtension("WEBGL_debug_renderer_info");
    if (!info || !SOFTWARE.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))) return renderer;
    renderer.dispose(); renderer.forceContextLoss();
  } catch { /* No graphics here: the caller says so. */ }
}

/** Each walk's path is smoothed once, then only read. */
class Paths {
  private curves = new WeakMap<Walk, CatmullRomCurve3>();
  at(walk: Walk, u: number) {
    let curve = this.curves.get(walk);
    if (!curve) { curve = new CatmullRomCurve3(walk.path.map((p) => new Vector3(p.x, 0, p.z)), false, "centripetal"); this.curves.set(walk, curve); }
    const along = Math.min(0.999, u), p = curve.getPointAt(along), way = curve.getTangentAt(along);
    return { x: p.x, z: p.z, face: Math.atan2(way.x, way.z) };
  }
}

/** The people in the room, each a figure reused for whoever has that place. */
class Cast {
  readonly lead: Figure; readonly bar: Figure; private helpers: Figure[]; private paths = new Paths(); private shown = new Map<string, Figure>(); private drawn?: string;
  constructor(scene: Scene, art: Art) {
    this.lead = new Figure(art, LEAD_LOOK); this.bar = new Figure(art, BAR_LOOK); this.helpers = LOOKS.map((look) => new Figure(art, look));
    for (const figure of this.all()) scene.add(figure.root);
  }
  all() { return [this.lead, this.bar, ...this.helpers]; }
  of(id: string) { const figure = id === "main" ? this.lead : id === "checks" ? this.bar : this.shown.get(id); return figure?.root.visible ? figure : undefined; }
  idAt(figure: Figure) { return figure === this.lead ? "main" : figure === this.bar ? "checks" : [...this.shown].find(([, other]) => other === figure)?.[0]; }

  private helper(actor: Actor, now: number, dt: number, speaker?: string) {
    const figure = this.helpers[actor.person.seat], act = doing(actor, now), seat = SEATS[actor.person.seat];
    this.shown.set(actor.person.id, figure); figure.talking = speaker === actor.person.id;
    if (act.kind === "away") return figure.hide();
    // Someone new to a place is set down where they are, not blended in from the last person's pose.
    const fresh = !figure.root.visible || !dt, turn = fresh ? 0 : dt;
    if (act.kind === "walk") { const at = this.paths.at(act.walk, act.at); figure.play("walk", fresh); return figure.place(at.x, at.z, at.face, turn); }
    if (act.kind === "meet") { const spot = MEETS[act.meet.spot]; figure.play(act.meet.by === "helper" || figure.talking ? "talk" : "listen", fresh); return figure.place(spot.x, spot.z, Math.atan2(LEAD.x - spot.x, LEAD.z - spot.z), turn); }
    if (act.kind === "pause") { figure.play(act.pause.pose, fresh); return figure.place(act.pause.at.x, act.pause.at.z, act.pause.face, turn); }
    figure.play(seat.sits ? "sit" : WAIT[actor.person.state] ?? "idle", fresh); figure.place(seat.x, seat.z, seat.face, turn);
  }
  private leader(direction: Direction, now: number, dt: number, speaker?: string) {
    const meet = direction.actors.map((actor) => doing(actor, now)).find((act) => act.kind === "meet"), state = direction.scene.lead?.state;
    this.lead.talking = speaker === "main";
    if (meet?.kind === "meet") { const spot = MEETS[meet.meet.spot]; this.lead.play(meet.meet.by === "lead" ? "talk" : "listen", !dt); return this.lead.place(LEAD.x, LEAD.z, Math.atan2(spot.x - LEAD.x, spot.z - LEAD.z), dt); }
    const own = state && WAIT[state]; this.lead.play(partying(direction, now) ? "dance" : own ?? FREE[Math.floor(now / FREE_MS) % FREE.length], !dt); this.lead.place(LEAD.x, LEAD.z, LEAD.face, dt);
  }
  direct(direction: Direction, now: number, dt: number) {
    const speaker = bubbleAt(direction, now)?.who;
    if (this.drawn !== direction.scene.turn) { this.helpers.forEach((figure) => figure.hide()); this.drawn = direction.scene.turn; }
    this.shown.clear();
    for (const actor of direction.actors) this.helper(actor, now, dt, speaker);
    for (const figure of this.helpers) if (![...this.shown.values()].includes(figure)) figure.hide();
    this.leader(direction, now, dt, speaker);
    this.bar.play(partying(direction, now) ? "cheer" : direction.scene.checks?.state === "working" ? "bar" : "idle", !dt); this.bar.place(3.75, -2.95, 0, dt);
    // A lost connection stops the clock: nobody is shown working on something nobody can see.
    const frozen = direction.scene.lead?.state === "reconnecting"; for (const figure of this.all()) figure.tick(frozen ? 0 : dt, now);
  }
  dispose() { this.all().forEach((figure) => figure.dispose()); }
}

/** The whole room when it fits; in a narrow pane, whoever matters most right now. */
class View {
  readonly camera = new PerspectiveCamera(LENS, 1, 0.1, 140); private yaw = 0; private pitch = 0; private x = 0.05; private close = 0; private tight = 4; private zoom = 0;
  turn(dx: number, dy: number) { this.yaw = Math.min(YAW, Math.max(-YAW, this.yaw - dx / 400)); this.pitch = Math.min(PITCH, Math.max(-PITCH, this.pitch + dy / 700)); }
  resize(aspect: number) {
    const high = 2 * CLOSEST * Math.tan(LENS * Math.PI / 360), tight = Math.min(high, Math.max(LEAST_HIGH, SEATS_SPAN / aspect));
    this.tight = tight; this.close = (high - tight) / (high - LEAST_HIGH); this.camera.fov = 2 * Math.atan(tight / 2 / CLOSEST) * 180 / Math.PI; this.camera.aspect = aspect; this.camera.updateProjectionMatrix();
  }
  /** `near` moves in on `focus`, from 0 for the whole room to 1; `sway` is how far the camera wanders. */
  follow(focus: number, dt: number, near = 0, sway = 0) {
    this.zoom += (near - this.zoom) * (dt ? Math.min(1, dt * 1.3) : 1); const closer = 1 - CLOSER * this.zoom; this.camera.fov = 2 * Math.atan(this.tight * closer / 2 / CLOSEST) * 180 / Math.PI; this.camera.updateProjectionMatrix();
    const wide = this.camera.aspect, away = Math.min(FAR, Math.max(TALL / wide, Math.min(NEAR, Math.max(CLOSEST, SEATS_WIDE / wide)))), half = away * Math.tan(this.camera.fov * Math.PI / 360) * this.camera.aspect, room = Math.max(0, HALF_ROOM - half);
    const to = Math.min(room, Math.max(-room, focus)) || 0.05; this.x += (to - this.x) * (dt ? Math.min(1, dt * 1.5) : 1);
    this.camera.position.set(this.x + Math.sin(this.yaw + sway) * away, 2 - 0.35 * this.close + this.pitch * 4, -1.2 + Math.cos(this.yaw + sway) * away); this.camera.lookAt(this.x, 1.42 + 0.1 * this.close + 0.12 * this.zoom, -1.2); this.camera.updateMatrixWorld();
  }
}
/** Between the lead and whoever is on the move or at work, latest first. */
function focusOf(direction: Direction, cast: Cast, now: number): number {
  const actor = [...direction.actors].reverse().find((other) => ["walk", "meet"].includes(doing(other, now).kind) && (other.person.state === "working" || other.steps.some((step) => step.kind === "meet"))) ?? [...direction.actors].reverse().find((other) => other.person.state === "working" || other.person.state === "waiting");
  const figure = actor && cast.of(actor.person.id); return figure ? (figure.root.position.x + LEAD.x) / 2 : 0.05;
}

/** Someone is with the lead, or saying something. */
const talking = (direction: Direction, now: number) => !!bubbleAt(direction, now) || direction.actors.some((actor) => doing(actor, now).kind === "meet");

/** Seated and working, so not someone still on their way there. */
const atWork = (direction: Direction, now: number) => new Set(direction.actors.filter((actor) => actor.person.state === "working" && doing(actor, now).kind === "seat").map((actor) => actor.person.seat));

/** Where the robot would like to be: by the pointer, else beside someone at work, else wandering. */
function errand(direction: Direction, cast: Cast, now: number, pointer: Vector3 | undefined, into: Vector3) {
  if (pointer) return into.copy(pointer);
  const working = direction.actors.filter((actor) => actor.person.state === "working" && cast.of(actor.person.id)), t = now / 1000, one = working[Math.floor(t / 6) % (working.length || 1)], figure = one && cast.of(one.person.id);
  if (figure) return into.set(figure.root.position.x - 0.55, 1.75 + Math.sin(t * 1.7) * 0.08, figure.root.position.z + 0.75);
  return into.set(Math.sin(t * 0.31) * 3.6, 1.95 + Math.sin(t * 0.83) * 0.18, 0.2 + Math.cos(t * 0.47) * 0.5);
}

/** Rejects when the wait is over, for a wait that cannot itself be stopped. */
const ended = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => { const stop = () => reject(signal.reason as Error); if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); });

export async function openStage3d(renderer: WebGLRenderer, { signal, onProgress, onLost }: StageOptions): Promise<Stage3d> {
  const canvas = renderer.domElement, scene = new Scene(), view = new View();
  let compiling: Promise<unknown> = Promise.resolve(), art: Art | undefined, room: Room | undefined, cast: Cast | undefined, extras: { robot: Robot; screens: Screens; confetti: Confetti; city: City; hologram: Hologram; glow: Glow } | undefined, size = { width: 1, height: 1 }, over = false;
  const lost = (event: Event) => { event.preventDefault(); if (!over) onLost(); };
  const dispose = () => {
    if (over) return; over = true;
    canvas.removeEventListener("webglcontextlost", lost); if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
    // three.js still asks after each material while it compiles, so they outlive that; losing the context ends it.
    void compiling.catch(() => {}).then(() => { cast?.dispose(); room?.dispose(); extras?.screens.dispose(); extras?.confetti.dispose(); extras?.city.dispose(); extras?.hologram.dispose(); extras?.glow.dispose(); scene.traverse((node) => { const mesh = node as Mesh; if (mesh.isMesh) mesh.geometry.dispose(); }); art?.dispose(); renderer.dispose(); });
  };
  canvas.addEventListener("webglcontextlost", lost);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap; renderer.toneMapping = NeutralToneMapping; renderer.setPixelRatio(Math.min(devicePixelRatio, FULL_RATIO));
  try {
    art = await loadArt(signal, onProgress); room = buildRoom(scene, renderer, art); cast = new Cast(scene, art); extras = { robot: new Robot(scene), screens: new Screens(scene, LEAD), confetti: new Confetti(scene), city: new City(scene), hologram: new Hologram(scene), glow: new Glow(renderer, scene, view.camera) };
    cast.all().forEach((figure) => { figure.root.visible = true; }); view.follow(0.05, 0);
    compiling = renderer.compileAsync(scene, view.camera); await Promise.race([compiling, ended(signal)]); signal.throwIfAborted();
  } catch (error) { dispose(); throw error; }
  const people = cast, { robot, screens, confetti, city, hologram, glow } = extras, place = new Vector3(), ray = new Raycaster(), wish = new Vector3(), gaze = new Vector3(), touch = new Vector3(); let pointed: Anchor | undefined, rained = 0, glowing = true;
  const aim = ({ x, y }: Anchor) => ray.setFromCamera(new Vector2(x / size.width * 2 - 1, 1 - y / size.height * 2), view.camera);
  /** The pointer as a place in the air in front of the tables, a little to its side so it can be seen. */
  const pointer = () => { if (!pointed) return; aim(pointed); const { origin, direction: way } = ray.ray; touch.copy(origin).addScaledVector(way, (0.3 - origin.z) / way.z); touch.x += 0.3; touch.y = Math.max(0.5, touch.y + 0.12); return touch; };
  const project = (id: string) => { const figure = people.of(id); if (!figure) return; figure.head.getWorldPosition(place); place.y += HEAD + figure.reach; place.project(view.camera); return { x: (place.x + 1) / 2 * size.width, y: (1 - place.y) / 2 * size.height }; };
  return {
    draw(direction, now, dt) { room!.board(direction.scene.orders); room!.busy(atWork(direction, now)); people.direct(direction, now, dt); 
      const busy = atWork(direction, now), party = partying(direction, now), near = pointer(), t = now / 1000;
      // It moves in on people talking, circles a party, and holds still for whoever is pointing at something.
      view.follow(focusOf(direction, people, now), dt, near ? 0 : talking(direction, now) ? 1 : party ? 0.25 : 0, near || !dt ? 0 : party ? Math.sin(t * 0.55) * 0.24 : Math.sin(t * 0.16) * 0.07); if (direction.scene.lead?.state === "working") busy.add(SEATS.length);
      errand(direction, people, now, near, wish); robot.tick(wish, near ? gaze.copy(view.camera.position) : gaze.set(wish.x + 0.5, 1.5, party ? 3 : 0.9), now, dt, party); screens.tick(busy, now, dt);
      if (party && dt && now - rained > 900) { rained = now; for (const x of [-4.5, -1.5, 1.5, 4.5]) confetti.throw(place.set(x, 1.9, 0.1), 26); }
      room!.party(party ? now : undefined); confetti.tick(now, dt); city.tick(now); hologram.show(direction.scene.states); hologram.tick(now, party); if (glowing) glow.draw(); else renderer.render(scene, view.camera); },
    pick(x, y) {
      aim({ x, y }); if (ray.ray.distanceSqToPoint(robot.root.position) < 0.07) return "robot";
      // A person is a post as wide as their shoulders: exact shapes would be slower, and harder to hit.
      const near = people.all().filter((figure) => figure.root.visible).map((figure) => ({ figure, at: ray.ray.distanceSqToSegment(figure.root.position, place.copy(figure.head.getWorldPosition(new Vector3())), undefined, undefined) })).filter(({ at }) => at < 0.09).sort((a, b) => b.figure.root.position.z - a.figure.root.position.z)[0];
      return near && people.idAt(near.figure);
    },
    point(at) { pointed = at; },
    poke() { robot.roll(performance.now()); confetti.throw(robot.root.position, 30, 0.7); },
    toss(id) { const head = id && people.of(id)?.head; if (head) { head.getWorldPosition(place); place.y += 0.3; confetti.throw(place, 34, 0.8); } },
    get tossing() { return confetti.flying; },
    anchor: project, look: (dx, dy) => view.turn(dx, dy),
    resize(width, height) { size = { width, height }; renderer.setSize(width, height, false); glow.resize(width, height); view.resize(width / height); },
    cheaper(level) { glowing = false; room!.cheaper(level); renderer.setPixelRatio(level > 1 ? 1 : Math.min(devicePixelRatio, 1.25)); renderer.setSize(size.width, size.height, false); },
    dispose,
  };
}
