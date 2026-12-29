// The room itself: a sunlit coffee shop that is also an office. Built once, then only its board changes.
import { AdditiveBlending, Box3, CanvasTexture, CircleGeometry, Color, CylinderGeometry, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, PointLight, PMREMGenerator, Scene, SphereGeometry, SpotLight, SRGBColorSpace, Vector2, Vector3, type BufferGeometry, type Material, type Object3D, type WebGLRenderer } from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { has, type Art } from "./art";
import { BOARD, LIGHT } from "../design/cafe";
import { SEATS, type Order } from "./places";

/** Where a laptop rests on someone sitting down, from the middle of their seat, in metres. */
const LAP = { ahead: 0.42, high: 0.6 };
type At = [x: number, y: number, z: number];
const TONE: Partial<Record<Order["state"], string>> = { working: BOARD.working, steady: BOARD.working, waiting: BOARD.waiting, failed: BOARD.failed, done: BOARD.done };
const MUGS = [0x3f7de0, 0xe8493f, 0xf5b81f, 0x2fa25a];

/** Puts simple shapes in the room, and knows every one of them so it can take them away again. */
class Builder {
  readonly group = new Group();
  readonly geometries: BufferGeometry[] = [];
  readonly materials: Material[] = [];
  constructor(private art: Art) {}
  picture(name: string) { return this.art.picture(name); }
  keep<M extends Material>(material: M) { this.materials.push(material); return material; }
  plain(color: number, roughness = 0.6, metalness = 0) { return this.keep(new MeshStandardMaterial({ color, roughness, metalness })); }
  glow(color: number, strength: number) { return this.keep(new MeshStandardMaterial({ color: 0, emissive: color, emissiveIntensity: strength })); }
  surface(name: string, repeat: [number, number], color: number, roughness: number, normal = true, colour = true) {
    return this.keep(new MeshStandardMaterial({ color, roughness, map: colour ? this.art.picture(name, { repeat }) : null, normalMap: normal ? this.art.picture(`${name}_n`, { colour: false, repeat }) : null }));
  }
  put(geometry: BufferGeometry, material: Material, at: At, { turn = 0, tilt = 0, casts = true, into = this.group as Group } = {}) {
    const mesh = new Mesh(geometry, material); this.geometries.push(geometry);
    mesh.position.set(...at); mesh.rotation.set(tilt, turn, 0); mesh.castShadow = casts; mesh.receiveShadow = true; into.add(mesh); return mesh;
  }
  box(size: At, material: Material, at: At, options?: Parameters<Builder["put"]>[3]) { return this.put(new RoundedBoxGeometry(...size, 1, Math.min(0.012, Math.min(...size) / 3)), material, at, options); }
}

type Palette = ReturnType<typeof palette>;
const palette = (b: Builder) => ({
  oak: b.surface("oak_veneer_01", [1.2, 0.6], 0xffe9cf, 0.6, false), steel: b.plain(0x1d1f21, 0.45, 0.6), white: b.plain(0xf1efe9, 0.7), alu: b.plain(0xc9ccd0, 0.35, 0.8),
  marble: b.surface("marble_01", [1.4, 0.5], 0xffffff, 0.3, false), paper: b.plain(0xf6f3ec, 0.75), sleeve: b.plain(0xb58a5c, 0.95), lid: b.plain(0x222222, 0.5), warm: b.glow(0xffd9a0, 2.6), line: b.glow(new Color(LIGHT.screen).getHex(), 2.2), pink: b.glow(new Color(LIGHT.pink).getHex(), 2.4),
});

function shell(b: Builder, p: Palette) {
  const flat = -Math.PI / 2;
  b.put(new PlaneGeometry(26, 16), b.surface("herringbone_parquet", [9.75, 6], 0xe9d8c8, 0.3), [0, 0, 3], { tilt: flat, casts: false });
  const brick = b.surface("painted_brick", [4, 1.75], 0xf0ece4, 0.85, true, false); brick.normalScale = new Vector2(1.6, 1.6);
  b.box([9.9, 5.4, 0.2], brick, [6.35, 2.7, -4.1]);
  for (const x of [-11.3, 11.3]) b.box([0.2, 5.4, 14], p.white, [x, 2.7, 2.8]);
  b.box([12.8, 0.5, 0.24], p.white, [-5, 5.2, -4.1]); b.box([12.8, 0.36, 0.34], p.oak, [-5, 0.18, -4]);
  b.put(new PlaneGeometry(23, 14), b.plain(0xe9e6df, 0.9), [0, 5.4, 3], { tilt: -flat });
  for (let i = -3; i <= 5; i++) b.box([i !== 5 ? 0.06 : 0.14, 4.8, 0.12], p.steel, [-6.4 + i * 1.56, 2.7, -4.05]);
  for (const y of [0.4, 1.9, 3.5, 4.95]) b.box([12.6, 0.06, 0.1], p.steel, [-4.9, y, -4.05]);
  b.put(new CircleGeometry(1.75, 64), b.surface("wool_boucle", [2, 2], 0xfff4e4, 0.95, false), [-3.75, 0.006, -0.75], { tilt: flat, casts: false });
}

function table(b: Builder, p: Palette, [x, height, z]: At, width = 1.4, depth = 0.72) {
  b.box([width, 0.045, depth], p.oak, [x, height - 0.022, z]); b.box([width - 0.06, 0.012, 0.012], p.line, [x, height - 0.052, z + depth / 2 - 0.02], { casts: false });
  for (const side of [-1, 1]) for (const end of [-1, 1]) b.box([0.04, height - 0.04, 0.04], p.steel, [x + side * (width / 2 - 0.08), (height - 0.04) / 2, z + end * (depth / 2 - 0.08)]);
}
function cup(b: Builder, p: Palette, [x, y, z]: At) {
  b.put(new CylinderGeometry(0.041, 0.03, 0.115, 20), p.paper, [x, y + 0.0575, z]); b.put(new CylinderGeometry(0.0395, 0.034, 0.05, 20), p.sleeve, [x, y + 0.06, z]); b.put(new CylinderGeometry(0.039, 0.043, 0.014, 20), p.lid, [x, y + 0.121, z]);
}
function laptop(b: Builder, p: Palette, [x, y, z]: At, turn = Math.PI) {
  const all = new Group(), lid = new Group(); all.position.set(x, y, z); all.rotation.y = turn; lid.position.set(0, 0.012, -0.112); lid.rotation.x = -0.32;
  b.box([0.33, 0.014, 0.23], p.alu, [0, 0.007, 0], { into: all }); b.box([0.33, 0.215, 0.008], p.alu, [0, 0.107, 0], { into: lid });
  b.put(new PlaneGeometry(0.31, 0.195), b.glow(0xbfd4e8, 1.1), [0, 0.107, 0.0048], { casts: false, into: lid }); all.add(lid); b.group.add(all); return all;
}
function bar(b: Builder, p: Palette) {
  b.box([7.8, 1.02, 0.62], p.oak, [6.3, 0.51, -2.35]); b.box([7.95, 0.05, 0.78], p.marble, [6.3, 1.05, -2.33]); b.box([7.8, 0.02, 0.02], p.warm, [6.3, 1.012, -1.985], { casts: false });
  for (let i = 0; i < 66; i++) b.box([0.05, 0.98, 0.03], p.oak, [2.48 + i * 0.117, 0.5, -2.02], { casts: false });
  b.box([7.6, 0.045, 0.3], p.oak, [6.4, 2.05, -3.85]); b.box([7.5, 0.015, 0.03], p.warm, [6.4, 2.022, -3.74], { casts: false });
  for (let i = 0; i < 9; i++) cup(b, p, [2.9 + i * 0.1, 2.075, -3.83]);
  const mugs = MUGS.map((color) => b.plain(color, 0.35)); for (let i = 0; i < 7; i++) b.put(new CylinderGeometry(0.055, 0.055, 0.15, 20), mugs[i % 4], [4.1 + i * 0.15, 2.15, -3.83]);
  for (const [x, z] of [[3.03, -2.22], [3.55, -2.22], [4, -2.22]]) b.put(new CylinderGeometry(0.2, 0.2, 0.014, 32), p.white, [x, 1.082, z]);
}

/** The middle of a model's underside, and how tall it is, in its own units. */
function footing(model: Object3D) {
  const box = new Box3().setFromObject(model), middle = box.getCenter(new Vector3());
  return { x: middle.x, y: box.min.y, z: middle.z, height: box.max.y - box.min.y };
}
/** Furniture from `room.glb`, sized by its height in metres and set down on its own middle. */
const FURNITURE: [name: string, x: number, z: number, height: number, turn?: number, y?: number][] = [
  ["sofa_02", -4.55, -1.85, 0.74, 0.5], ["mid_century_lounge_chair", -2.75, -1.6, 1.08, -0.75], ["modern_coffee_table_01", -3.75, -0.4, 0.36, Math.PI / 2 + 0.2], ["CoffeeCart_01", 5, -3.25, 1.5],
  ["potted_plant_01", -6, -3.2, 1.75], ["potted_plant_01", -9.6, -3.1, 1.9, 1], ["sofa_02", -7, -2, 0.74, 0.1], ["modern_coffee_table_01", -7.5, -0.6, 0.36, Math.PI / 2], ["mid_century_lounge_chair", -9, -1.4, 1.08, 0.8], ["potted_plant_02", 7.4, -3.85, 0.45, 0.6, 2.07], ["potted_plant_02", 9.2, -3.85, 0.4, 2, 2.07], ["hanging_industrial_lamp", -4, -0.9, 0.95, 0.5, 2.36], ["hanging_industrial_lamp", -7.8, -0.9, 0.95, 1, 2.3], ["hanging_industrial_lamp", 7.5, -1.2, 0.95, 0, 2.32], ["potted_plant_01", 1.35, -3.55, 1.5, 2.1], ["potted_plant_02", 1.85, -3.3, 0.9], ["potted_plant_02", -3.4, -3.55, 0.7, 1],
  ["croissant", 2.95, -2.15, 0.055, 0.4, 1.09], ["croissant", 3.13, -2.2, 0.055, -0.5, 1.09], ["croissant", 3.02, -2.32, 0.055, 1.4, 1.09], ["carrot_cake", 3.55, -2.22, 0.1, 0, 1.09], ["strawberry_chocolate_cake", 4, -2.22, 0.085, 0, 1.09],
  ["wall_clock", 2.2, -3.98, 0.42, 0, 3.3], ["hanging_industrial_lamp", -0.95, -0.8, 0.95, 0, 2.38], ["hanging_industrial_lamp", -0.1, -0.8, 0.95, 0.8, 2.3],
];
function furnish(b: Builder, art: Art) {
  const looks = new Map<string, Material>();
  const look = (source: MeshStandardMaterial) => {
    const [name, cutout] = source.name.split("|"), kept = looks.get(name); if (kept) return kept;
    const made = b.keep(new MeshStandardMaterial({ color: source.color, map: has(`${name}.webp`) ? art.picture(name) : null, normalMap: has(`${name}_n.webp`) ? art.picture(`${name}_n`, { colour: false }) : null, roughness: source.roughness, metalness: source.metalness, side: source.side, alphaTest: cutout ? 0.4 : 0 }));
    looks.set(name, made); return made;
  };
  for (const [name, x, z, height, turn = 0, y = 0] of FURNITURE) {
    const model = art.room.getObjectByName(`set_${name}`); if (!model) continue;
    const piece = model.clone(), holder = new Group(), box = footing(piece);
    piece.position.set(piece.position.x - box.x, piece.position.y - box.y, piece.position.z - box.z); holder.add(piece);
    piece.traverse((node) => { const mesh = node as Mesh; if (!mesh.isMesh) return; const source = mesh.material as MeshStandardMaterial;
      // The clock's glass: a see-through part with no picture would be drawn as a blank disc.
      if (source.name.endsWith("|cut") && !has(`${source.name.split("|")[0]}.webp`)) { mesh.visible = false; return; }
      mesh.material = look(source); mesh.castShadow = mesh.receiveShadow = true; });
    holder.scale.setScalar(height / box.height); holder.position.set(x, y, z); holder.rotation.y = turn; b.group.add(holder);
  }
}

const LAMP = 0xffb566;
/** Low evening sun through the windows, a soft light on faces, and the lamps. */
function light(scene: Scene) {
  const sun = new DirectionalLight(0xff7f8a, 1.9); sun.position.set(-6.2, 7.6, -9); sun.target.position.set(-0.4, 0, 0.2); sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 8, bottom: -7, near: 1, far: 26 }); sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.02; sun.shadow.radius = 3;
  const face = new SpotLight(0xffe2c4, 85, 18, 0.8, 0.9, 1.6); face.position.set(2.8, 4.9, 6.4); face.target.position.set(0, 0.9, -0.8); face.castShadow = true; face.shadow.mapSize.set(1024, 1024); face.shadow.radius = 6; face.shadow.bias = -0.0006;
  scene.add(sun, sun.target, face, face.target, new HemisphereLight(0x8fa0d8, 0x8a5a38, 0.55));
  const lamps: PointLight[] = [];
  for (const [x, y, z, power = 7] of [[-0.5, 2.5, -0.8], [1.75, 2.6, -0.6], [4.3, 1.85, -2.9, 1.6], [-4, 2.6, -0.9], [-7.8, 2.5, -0.9], [7.4, 2.5, -1.8, 4]]) { const lamp = new PointLight(LAMP, power, 6, 1.8); lamp.position.set(x, y, z); scene.add(lamp); lamp.userData.power = power; lamps.push(lamp); }
  return { shades: [sun, face], lamps };
}

/** What shiny things reflect: a few soft lights rather than a photograph, which would weigh megabytes. */
function reflections(renderer: WebGLRenderer) {
  const studio = new Scene(), ball = new SphereGeometry(3, 12, 12), made: Material[] = []; studio.background = new Color(0x8f9396);
  for (const [color, x, y, z, strength] of [[0xcfe4ff, -5, 4, -8, 4], [0xfff0d8, 5, 7, 6, 2.5], [0xb48a60, 0, -8, 0, 0.8]]) { const lamp = new Mesh(ball, new MeshBasicMaterial({ color: new Color(color).multiplyScalar(strength) })); lamp.position.set(x, y, z); studio.add(lamp); made.push(lamp.material); }
  const maker = new PMREMGenerator(renderer), target = maker.fromScene(studio, 0.05); maker.dispose(); ball.dispose(); made.forEach((material) => material.dispose());
  return target;
}

/** The house sign, as bent glass tubes: only their light is drawn, so the wall shows between them. */
function neon() {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1024, height: 512 }), g = canvas.getContext("2d")!, texture = new CanvasTexture(canvas); texture.colorSpace = SRGBColorSpace;
  g.fillStyle = "black"; g.fillRect(0, 0, 1024, 512); g.textAlign = "center"; g.lineJoin = "round"; g.font = `700 330px ${getComputedStyle(document.documentElement).getPropertyValue("--font") || "sans-serif"}`;
  for (const [width, alpha] of [[34, 0.1], [20, 0.18], [9, 1]]) { g.globalAlpha = alpha; g.lineWidth = width; g.strokeStyle = "white"; g.strokeText("OYA", 512, 370); }
  return texture;
}

/** The orders on the wall: this job's latest steps, in the words the job strip uses. */
class Board {
  private canvas = Object.assign(document.createElement("canvas"), { width: 1100, height: 550 });
  readonly texture = new CanvasTexture(this.canvas);
  private shown?: string;
  constructor() { this.texture.colorSpace = SRGBColorSpace; this.texture.anisotropy = 4; }
  draw(orders: Order[]) {
    const key = JSON.stringify(orders); if (key === this.shown) return;
    this.shown = key;
    const g = this.canvas.getContext("2d")!, font = getComputedStyle(document.documentElement).getPropertyValue("--font") || "sans-serif";
    g.fillStyle = BOARD.ground; g.fillRect(0, 0, 1100, 550); g.fillStyle = BOARD.text; g.font = `600 72px ${font}`; g.fillText("Orders", 60, 100); g.font = `500 58px ${font}`;
    if (!orders.length) { g.fillStyle = BOARD.muted; g.fillText("Nothing on order yet", 60, 200); }
    orders.forEach((order, i) => {
      const y = 205 + i * 94; g.textAlign = "right"; g.fillStyle = TONE[order.state] ?? BOARD.muted; g.fillText(order.label, 1040, y, 460);
      g.textAlign = "left"; g.fillStyle = BOARD.text; g.fillText(order.name, 60, y, 480); g.fillStyle = BOARD.rule; g.fillRect(60, y + 28, 980, 2);
    });
    this.texture.needsUpdate = true;
  }
}

export interface Room { /** Lamps go round the colours while there is a `now`. */ party(now?: number): void; board(orders: Order[]): void; /** Which places have someone at work in them: those in armchairs get a laptop. */ busy(seats: Set<number>): void; cheaper(level: number): void; dispose(): void }

export function buildRoom(scene: Scene, renderer: WebGLRenderer, art: Art): Room {
  const b = new Builder(art), p = palette(b), board = new Board(), { shades: lights, lamps } = light(scene), env = reflections(renderer);
  shell(b, p); bar(b, p); furnish(b, art);
  table(b, p, [-0.55, 0.94, -0.78], 1.5); laptop(b, p, [-0.55, 0.94, -0.86]); cup(b, p, [-0.05, 0.94, -0.72]);
  table(b, p, [2.35, 0.94, -0.55]); laptop(b, p, [2.3, 0.94, -0.62]); cup(b, p, [1.82, 0.94, -0.5]);
  table(b, p, [4.35, 0.94, -0.55], 1.3); laptop(b, p, [4.3, 0.94, -0.62]); table(b, p, [6.3, 0.94, -0.55], 1.3); laptop(b, p, [6.25, 0.94, -0.62]); cup(b, p, [6.75, 0.94, -0.5]); table(b, p, [-1.75, 0.94, -2.8], 0.9, 0.6); laptop(b, p, [-1.75, 0.94, -2.86]); cup(b, p, [-3.75, 0.36, -0.35]);
  b.box([1.84, 0.96, 0.05], p.steel, [4.4, 2.66, -3.95]);
  b.put(new PlaneGeometry(1.76, 0.88), b.keep(new MeshStandardMaterial({ map: board.texture, emissiveMap: board.texture, emissive: 0xffffff, emissiveIntensity: 0.45, roughness: 0.9 })), [4.4, 2.66, -3.92], { casts: false });
  b.box([12.5, 0.02, 0.02], p.line, [-5, 0.39, -3.82], { casts: false }); b.box([7.8, 0.02, 0.02], p.pink, [6.3, 0.06, -1.99], { casts: false }); b.box([9.6, 0.025, 0.025], p.pink, [6.35, 3.22, -3.98], { casts: false });
  const sign = neon(); b.put(new PlaneGeometry(1.9, 0.95), b.keep(new MeshBasicMaterial({ map: sign, color: new Color(LIGHT.robot).multiplyScalar(2.2), transparent: true, depthWrite: false, blending: AdditiveBlending })), [6.75, 2.62, -3.94], { casts: false });
  const spill = new PointLight(LIGHT.robot, 0.7, 3.2, 1.8); spill.position.set(6.75, 2.6, -3.1); const wash = new PointLight(LIGHT.pink, 5, 7, 1.6); wash.position.set(-6, 1.4, -3.2); scene.add(spill, wash);
  scene.add(b.group); scene.background = new Color(0xcfe2f2); scene.environment = env.texture; scene.environmentIntensity = 0.38;
  const laps = SEATS.map((seat) => seat.sits ? laptop(b, p, [seat.x + Math.sin(seat.face) * LAP.ahead, LAP.high, seat.z + Math.cos(seat.face) * LAP.ahead], seat.face + Math.PI) : undefined);
  board.draw([]);
  return {
    board: (orders) => board.draw(orders),
    party: (now) => lamps.forEach((lamp, i) => { if (now === undefined) lamp.color.set(LAMP); else lamp.color.setHSL((now / 1600 + i / lamps.length) % 1, 0.95, 0.6); lamp.intensity = lamp.userData.power * (now === undefined ? 1 : 1.5); }),
    busy: (seats) => laps.forEach((lap, seat) => { if (lap) lap.visible = seats.has(seat); }),
    // First the light on faces stops casting, then the sun: the room keeps its shape as long as it can.
    cheaper: (level) => lights.forEach((lamp, i) => { if (level >= 2 - i) lamp.castShadow = false; }),
    dispose() { b.geometries.forEach((geometry) => geometry.dispose()); b.materials.forEach((material) => material.dispose()); board.texture.dispose(); sign.dispose(); env.dispose(); lights.forEach((lamp) => lamp.dispose()); },
  };
}
