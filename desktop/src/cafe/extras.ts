// The parts of the café that are from later on: a small robot, screens made of light, and confetti.
import { AdditiveBlending, CapsuleGeometry, Color, DoubleSide, DynamicDrawUsage, Group, InstancedMesh, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, PointLight, ShaderMaterial, SphereGeometry, TorusGeometry, Vector3, type Scene } from "three";
import { CONFETTI, LIGHT } from "../design/cafe";
import { SEATS } from "./places";

const ROLL_MS = 900, TAU = Math.PI * 2;
/** Hovers about, comes to whoever points at the room, and turns somersaults when it is pleased. */
export class Robot {
  readonly root = new Group(); private eyes: Mesh[] = []; private ring: Mesh; private rolled = -1e9; private speed = new Vector3(); private aim = new Vector3();
  constructor(scene: Scene) {
    const shell = new MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.25, metalness: 0.1 }), face = new MeshStandardMaterial({ color: 0x07090c, roughness: 0.12, metalness: 0.4 }), glow = new MeshBasicMaterial({ color: new Color(LIGHT.robot).multiplyScalar(2) });
    const add = (mesh: Mesh, x: number, y: number, z: number) => { mesh.position.set(x, y, z); mesh.castShadow = true; this.root.add(mesh); return mesh; };
    add(new Mesh(new SphereGeometry(0.17, 40, 28), shell), 0, 0, 0).scale.set(1, 0.92, 0.95);
    add(new Mesh(new SphereGeometry(0.15, 40, 24), face), 0, 0.012, 0.042).scale.set(0.9, 0.62, 0.9);
    for (const side of [-1, 1]) { this.eyes.push(add(new Mesh(new CapsuleGeometry(0.018, 0.03, 6, 12), glow), side * 0.05, 0.018, 0.17)); add(new Mesh(new SphereGeometry(0.045, 20, 14), shell), side * 0.185, -0.01, 0).scale.set(0.5, 1, 1); }
    this.ring = add(new Mesh(new TorusGeometry(0.075, 0.009, 10, 40), glow), 0, -0.19, 0); this.ring.rotation.x = Math.PI / 2; this.ring.castShadow = false;
    const lamp = new PointLight(LIGHT.robot, 1.1, 1.8, 1.8); lamp.position.y = -0.25; this.root.add(lamp);
    this.root.position.set(0.6, 2.05, 0.1); scene.add(this.root);
  }
  roll(now: number) { if (now - this.rolled > ROLL_MS) this.rolled = now; }
  /** `to` is where it would like to be; `look` is what it looks at. */
  tick(to: Vector3, look: Vector3, now: number, dt: number, happy: boolean) {
    const at = this.root.position, t = now / 1000;
    if (dt) { this.aim.copy(to).sub(at).multiplyScalar(2.6); this.speed.lerp(this.aim, Math.min(1, dt * 4)); if (this.speed.length() > 4) this.speed.setLength(4); at.addScaledVector(this.speed, dt); at.y += Math.sin(t * 2.3) * 0.05 * dt; }
    if (happy) this.roll(now);
    const u = Math.min(1, Math.max(0, (now - this.rolled) / ROLL_MS)), ease = u * u * (3 - 2 * u);
    this.root.rotation.set(Math.max(-0.5, Math.min(0.5, (at.y - look.y) * 0.35)) + this.speed.z * 0.08, Math.max(-1.1, Math.min(1.1, Math.atan2(look.x - at.x, Math.max(0.6, look.z - at.z)))), -this.speed.x * 0.16 + ease * TAU);
    const blink = t % 3.7 < 0.12 ? 0.12 : u < 1 ? 0.55 : 1; for (const eye of this.eyes) eye.scale.y = blink;
    this.ring.scale.setScalar(1 + Math.sin(t * 6) * 0.12);
  }
}

const GLASS = {
  vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  // Lines of light being written, new ones pushing the rest up. A picture of work, not of any real file.
  fragmentShader: `varying vec2 at; uniform float time; uniform float seed; uniform vec3 tint; uniform vec3 mark;
    float chance(vec2 p) { return fract(sin(dot(p, vec2(12.99, 78.23)) + seed) * 43758.55); }
    void main() {
      float pace = time * 1.6, rows = 9.0, y = at.y * rows - 0.6 - fract(pace), row = floor(y) - floor(pace), part = fract(y);
      float start = 0.08 + floor(chance(vec2(row, 1.0)) * 3.0) * 0.06, width = 0.2 + chance(vec2(row, 2.0)) * 0.55, newest = y < 1.0 ? fract(pace) : 1.0;
      float word = step(0.12, fract(at.x * 9.0 + chance(vec2(row, 3.0)))), line = step(start, at.x) * step(at.x, min(0.93, start + width * newest)) * smoothstep(0.24, 0.34, part) * smoothstep(0.76, 0.66, part) * word * step(0.0, y) * step(at.y, 0.93);
      vec2 edge = min(at, 1.0 - at) * vec2(1.6, 1.0); float rim = smoothstep(0.022, 0.008, min(edge.x, edge.y)), sweep = 0.05 * smoothstep(0.08, 0.0, abs(fract(time * 0.23) - at.y));
      vec3 light = mix(tint, mark, step(0.72, chance(vec2(row, 4.0))));
      gl_FragColor = vec4(light * line * 1.9 + tint * (0.09 + rim * 1.3 + sweep), 1.0);
    }`,
};
/** A sheet of light beside everyone at work, and beside nobody else. */
export class Screens {
  private sheets: { mesh: Mesh; glass: ShaderMaterial; shown: number }[];
  constructor(scene: Scene, lead: { x: number; z: number }) {
    const shape = new PlaneGeometry(0.72, 0.46);
    this.sheets = [...SEATS, { ...lead, face: 0, sits: false }].map((seat, i) => {
      const glass = new ShaderMaterial({ ...GLASS, transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending, uniforms: { time: { value: 0 }, seed: { value: i * 7.3 }, tint: { value: new Color(LIGHT.screen) }, mark: { value: new Color(LIGHT.mark) } } });
      const mesh = new Mesh(shape, glass), low = seat.sits; mesh.position.set(seat.x + (low ? 0.12 : -0.66), low ? 0.86 : 1.36, seat.z + (low ? 0.8 : 0.4)); mesh.rotation.y = low ? 0 : 0.28; mesh.visible = false; scene.add(mesh); return { mesh, glass, shown: 0 };
    });
  }
  /** `busy` holds the places at work; the lead's comes after everyone else's. */
  tick(busy: Set<number>, now: number, dt: number) {
    this.sheets.forEach((sheet, i) => { sheet.shown = dt ? Math.max(0, Math.min(1, sheet.shown + (busy.has(i) ? dt : -dt) * 3)) : Number(busy.has(i)); sheet.mesh.visible = sheet.shown > 0; sheet.mesh.scale.set(Math.min(1, sheet.shown * 2), 0.04 + 0.96 * Math.max(0, sheet.shown * 2 - 1), 1); sheet.glass.uniforms.time.value = now / 1000 % 1000; });
  }
  dispose() { this.sheets.forEach(({ glass }) => glass.dispose()); }
}

const PIECES = 420, FALL = 2.6, DRAG = 1.4;
/** Thrown, and gone once it has fallen. */
export class Confetti {
  private mesh = new InstancedMesh(new PlaneGeometry(0.045, 0.07), new MeshBasicMaterial({ side: DoubleSide }), PIECES); private bits = Array.from({ length: PIECES }, () => ({ at: new Vector3(0, -9, 0), go: new Vector3(), spin: 0, left: 0 })); private next = 0; private body = new Object3D();
  constructor(scene: Scene) { this.mesh.instanceMatrix.setUsage(DynamicDrawUsage); this.mesh.frustumCulled = false; this.mesh.visible = false; for (let i = 0; i < PIECES; i++) this.mesh.setColorAt(i, new Color(CONFETTI[i % CONFETTI.length])); scene.add(this.mesh); }
  throw(from: Vector3, count: number, strength = 1) {
    for (let i = 0; i < count; i++) { const bit = this.bits[this.next = (this.next + 1) % PIECES], turn = Math.random() * TAU, out = Math.random() * 1.7 * strength; bit.at.copy(from); bit.go.set(Math.cos(turn) * out, (1.4 + Math.random() * 1.9) * strength, Math.sin(turn) * out); bit.spin = Math.random() * 9; bit.left = 4; }
    this.mesh.visible = true;
  }
  get flying() { return this.mesh.visible; }
  tick(now: number, dt: number) {
    if (!this.mesh.visible) return;
    let any = false;
    this.bits.forEach((bit, i) => {
      if (bit.left > 0) { any = true; bit.left -= dt; bit.go.multiplyScalar(Math.max(0, 1 - DRAG * dt)); bit.go.y -= FALL * dt; bit.at.addScaledVector(bit.go, dt); if (bit.at.y < 0.02) { bit.at.y = 0.02; bit.go.set(0, 0, 0); } }
      const turning = bit.at.y > 0.03 ? now / 130 + bit.spin : bit.spin; this.body.position.copy(bit.at); this.body.rotation.set(turning, bit.spin, turning * 0.7); this.body.scale.setScalar(Math.max(0, Math.min(1, bit.left * 2))); this.body.updateMatrix(); this.mesh.setMatrixAt(i, this.body.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.visible = any;
  }
  dispose() { this.mesh.dispose(); }
}
