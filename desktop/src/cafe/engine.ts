// Runs the café: opens the stage, keeps the clock, and draws only while somebody can see it.
import { celebrate, enliven } from "./life";
import { IDLE_FPS, LIFE_LEAST_MS, LIFE_MS, LIFE_SPREAD_MS, LOAD_LIMIT_MS, REST_MS, MOVING_FPS } from "./constants";
import { bubbleAt, direct, moving, speak, type Bubble, type Direction } from "./director";
import { FULL, pace, type Pace } from "./quality";
import type { Scene } from "./places";
import { graphics, openStage3d, type Stage3d } from "./stage";

/** `none` is a computer without 3D graphics; `failed` and `lost` can be tried again. */
export type Condition = "loading" | "ready" | "none" | "failed" | "lost";
export interface Watch { condition(now: Condition): void; progress(done: number): void; bubble(now?: Bubble): void; frame(stage: Stage3d): void; slow(): void }
/** Stills need no more than this to notice that a bubble has ended. */
const busy = (scene: Scene) => [scene.lead, scene.checks, ...scene.people].some((person) => person?.state === "working" || person?.state === "waiting");
const STILL_FPS = 2, LONGEST_STEP_S = 0.05, SETTLE_MS = 1000;

export class Engine {
  readonly canvas = document.createElement("canvas");
  private stage?: Stage3d; private abort = new AbortController(); private request = 0; private direction?: Direction; private said?: Bubble;
  private shown = false; private drawn = 0; private resumed = 0; private pace: Pace = FULL; private dragging = false; private pointing = false; private next = 0; private roused = 0; private size = { width: 0, height: 0 };
  constructor(private watch: Watch, private still: boolean) {}

  async open() {
    const renderer = graphics(this.canvas); if (!renderer) return this.watch.condition("none");
    const limit = setTimeout(() => this.abort.abort(), LOAD_LIMIT_MS), closed = () => this.closed;
    try {
      const stage = await openStage3d(renderer, { signal: this.abort.signal, onProgress: this.watch.progress, onLost: () => { this.lost = true; this.stop(); this.abort.abort(); this.watch.condition("lost"); } });
      if (closed() || this.lost) return stage.dispose();
      this.stage = stage; if (this.size.width) stage.resize(this.size.width, this.size.height);
      this.watch.condition("ready"); this.wake();
    } catch (error) { if (!closed() && !this.lost) { console.warn("The café did not open", error); this.watch.condition("failed"); } } finally { clearTimeout(limit); }
  }
  private closed = false; private lost = false;
  /** `still` puts people in place without showing how they got there. */
  set(scene: Scene, { still = false, asked }: { still?: boolean; asked?: Record<string, string | undefined> } = {}) {
    this.direction = direct(this.direction, scene, performance.now(), { still: still || this.still || !this.stage || !this.shown, asked }); this.wake();
  }
  /** Something changed or somebody is looking: draw again for a while. */
  private wake() { this.roused = performance.now(); this.start(); }
  say(id: string, text: string) { if (this.direction) this.direction = speak(this.direction, id, text, performance.now()); this.wake(); }
  /** Something went well: a little confetti over whoever did it, or a party. */
  win(who: string, party?: boolean) { if (this.still || !this.direction) return; this.stage?.toss(who); if (party) this.direction = celebrate(this.direction, performance.now()); this.wake(); }
  point(at?: { x: number; y: number }) { if (this.still) return; this.stage?.point(at); this.pointing = !!at; if (at) this.wake(); }
  poke() { if (!this.still) { this.stage?.poke(); this.wake(); } }
  /** Now and then somebody free gets up, for as long as anyone is likely to be watching. */
  private live(now: number) {
    if (this.still || !this.direction || now < this.next || now - this.roused > LIFE_MS) return;
    this.next = now + LIFE_LEAST_MS + Math.random() * LIFE_SPREAD_MS; this.direction = enliven(this.direction, now, Math.random);
  }
  resize(width: number, height: number) { this.size = { width, height }; if (!width || !height || !this.stage) return;
    this.stage.resize(width, height); this.wake();
    // Resizing empties the picture, and under a dialog no next frame is coming to fill it.
    if (!this.request && this.direction && !this.lost) this.stage.draw(this.direction, this.drawn || performance.now(), 0);
  }
  show(shown: boolean) { if (this.shown === shown) return; this.shown = shown; if (shown) this.wake(); else this.stop(); }
  look(dx: number, dy: number) { if (!this.still) { this.stage?.look(dx, dy); this.wake(); } }
  drag(on: boolean) { this.dragging = on; }
  pick(x: number, y: number) { return this.stage?.pick(x, y); }
  private stop() { cancelAnimationFrame(this.request); this.request = 0; }
  private start() { if (this.request || !this.shown || !this.stage) return; this.drawn = 0; this.resumed = performance.now(); this.request = requestAnimationFrame(this.tick); }
  private tick = () => {
    this.request = requestAnimationFrame(this.tick);
    const now = performance.now(); this.live(now); const direction = this.direction; if (!direction || !this.stage) return;
    const fps = this.still ? STILL_FPS : this.dragging || this.pointing || this.stage.tossing || moving(direction, now) || bubbleAt(direction, now) ? MOVING_FPS : IDLE_FPS, target = 1000 / fps, took = now - this.drawn;
    // A little early is on time: screens tick on their own beat, and waiting for the next would halve the rate.
    if (this.drawn && took < target * 0.8) return;
    // Judged against the lower rate, since a Mac saving power gives a page thirty frames and no more.
    if (this.drawn && !this.still && now - this.resumed > SETTLE_MS) this.keepUp(took, Math.max(target, 1000 / IDLE_FPS), now);
    this.stage.draw(direction, now, this.still || !this.drawn ? 0 : Math.min(LONGEST_STEP_S, took / 1000)); this.drawn = now;
    const said = bubbleAt(direction, now); if (said !== this.said) { this.said = said; this.watch.bubble(said); }
    this.watch.frame(this.stage);
    if (!busy(direction.scene) && !this.dragging && !moving(direction, now) && !said && now - this.roused > (this.still ? REST_MS : LIFE_MS)) this.stop();
  };
  private keepUp(took: number, target: number, now: number) {
    const next = pace(this.pace, took, target, now);
    if (next.level !== this.pace.level) this.stage!.cheaper(next.level);
    if (next.slow && !this.pace.slow) this.watch.slow();
    this.pace = next;
  }
  close() { this.closed = true; this.stop(); this.abort.abort(); this.stage?.dispose(); this.stage = undefined; this.canvas.remove(); }
}
