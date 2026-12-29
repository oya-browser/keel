// The job itself, floating in the middle of the room: one arc for each stage, lit as that stage stands.
import { AdditiveBlending, CanvasTexture, CircleGeometry, Color, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SRGBColorSpace, type Scene } from "three";
import type { StageState } from "../jobs";
import { BOARD, LIGHT } from "../design/cafe";

const TONE: Partial<Record<StageState, string>> = { working: BOARD.working, steady: BOARD.working, waiting: BOARD.waiting, failed: BOARD.failed, done: LIGHT.screen };
const TURN = Math.PI * 2, GAP = 0.09, INNER = 0.42, OUTER = 0.5, BRIGHT = 1.9, PLAIN = 0.22, FACE = 256;

export class Hologram {
  private root = new Group(); private arcs = new Group(); private ticks: Mesh; private face: Mesh; private glass: Mesh; private canvas = Object.assign(document.createElement("canvas"), { width: FACE, height: FACE }); private words = new CanvasTexture(this.canvas); private shown = ""; private states: StageState[] = [];
  constructor(scene: Scene) {
    const light = (colour: string, strength: number, opacity = 1) => new MeshBasicMaterial({ color: new Color(colour).multiplyScalar(strength), transparent: true, opacity, depthWrite: false, side: DoubleSide, blending: AdditiveBlending });
    this.ticks = new Mesh(new RingGeometry(0.56, 0.575, 72, 1, 0, TURN * 0.7), light(LIGHT.screen, 1.4, 0.8)); this.words.colorSpace = SRGBColorSpace;
    const text = light(BOARD.text, 1.5); text.map = this.words; this.face = new Mesh(new PlaneGeometry(0.66, 0.66), text);
    // Dark glass behind it: light alone cannot be read against the pale brick.
    this.glass = new Mesh(new CircleGeometry(OUTER, 48), new MeshBasicMaterial({ color: BOARD.ground, transparent: true, opacity: 0.72, depthWrite: false })); this.glass.position.z = -0.01; this.glass.renderOrder = -1;
    this.root.add(this.glass, this.arcs, this.ticks, this.face); this.root.position.set(0.95, 2.18, -2.1); scene.add(this.root);
  }
  private clear() { for (const arc of this.arcs.children as Mesh<RingGeometry, MeshBasicMaterial>[]) { arc.geometry.dispose(); arc.material.dispose(); } this.arcs.clear(); }
  /** Only what has really been reported: how many stages there are so far, and how many are done. */
  show(states: StageState[]) {
    const key = states.join(); if (key === this.shown) return; this.shown = key; this.states = states; this.clear(); this.root.visible = states.length > 0;
    const each = TURN / Math.max(1, states.length);
    states.forEach((state, i) => { const tone = TONE[state], arc = new Mesh(new RingGeometry(INNER, OUTER, 24, 1, Math.PI / 2 - (i + 1) * each + GAP / 2, each - GAP), new MeshBasicMaterial({ color: new Color(tone ?? BOARD.muted).multiplyScalar(tone ? BRIGHT : PLAIN), transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending })); this.arcs.add(arc); });
    const g = this.canvas.getContext("2d")!, font = getComputedStyle(document.documentElement).getPropertyValue("--font") || "sans-serif", done = states.filter((state) => state === "done").length;
    g.clearRect(0, 0, FACE, FACE); g.textAlign = "center"; g.fillStyle = BOARD.text; g.font = `600 84px ${font}`; g.fillText(`${done}/${states.length}`, FACE / 2, 140); g.font = `500 30px ${font}`; g.fillText("done", FACE / 2, 182); this.words.needsUpdate = true;
  }
  tick(now: number, party: boolean) {
    const t = now / 1000; this.ticks.rotation.z = -t * (party ? 4 : 0.5); this.root.position.y = 2.18 + Math.sin(t * 1.1) * 0.02; this.root.rotation.y = Math.sin(t * 0.5) * 0.22;
    this.arcs.children.forEach((arc, i) => { const live = this.states[i] === "working" || this.states[i] === "waiting"; arc.scale.setScalar(party ? 1 + 0.08 * Math.sin(t * 9 + i) : live ? 1 + 0.035 * (1 + Math.sin(t * 5 + i)) : 1); });
  }
  dispose() { this.clear(); this.words.dispose(); (this.ticks.material as MeshBasicMaterial).dispose(); (this.face.material as MeshBasicMaterial).dispose(); (this.glass.material as MeshBasicMaterial).dispose(); }
}
