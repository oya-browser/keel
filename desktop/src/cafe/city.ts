// The city outside the windows: towers with lit rooms, traffic in the air, and a late sky.
// Drawn from numbers rather than a photograph, so it moves and weighs nothing.
import { AdditiveBlending, BoxGeometry, Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Object3D, PlaneGeometry, ShaderMaterial, type Scene } from "three";
import { CITY } from "../design/cafe";

const TOWERS = 150, CARS = 110, NEAR_Z = -27, DEEP = 62, WIDE = 120, FLOOR = -46, SPAN = 90;
const HASH = "float chance(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }";
/** The same towers every time: a skyline people can get to know. */
function numbers(seed: number) { let at = seed; return () => { at = (at * 16807) % 2147483647; return at / 2147483647; }; }

const TOWER = {
  vertexShader: `attribute float lot; varying vec3 at; varying vec3 side; varying float id; varying float far; varying float top;
    void main() { vec3 size = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); at = position * size; side = normal; id = lot; top = size.y * 0.5 - at.y; vec4 seen = modelViewMatrix * instanceMatrix * vec4(position, 1.0); far = -seen.z; gl_Position = projectionMatrix * seen; }`,
  fragmentShader: `${HASH} varying vec3 at; varying vec3 side; varying float id; varying float far; varying float top; uniform float time; uniform vec3 haze; uniform vec3 warm; uniform vec3 cool; uniform vec3 neon; uniform vec3 pink;
    void main() {
      float along = abs(side.x) > 0.5 ? at.z : at.x; vec2 size = vec2(0.2 + 0.14 * fract(id * 7.7), 0.34); vec2 cell = floor(vec2(along, at.y) / size), in_ = fract(vec2(along, at.y) / size);
      float pane = step(0.14, in_.x) * step(in_.x, 0.86) * step(0.24, in_.y) * step(in_.y, 0.8), dice = chance(cell + id * 17.0), late = step(0.6 + 0.22 * fract(id * 3.1), dice), change = step(0.985, chance(cell + floor(time * 0.12 + dice * 9.0)));
      vec3 room = mix(warm, cool, step(0.68, chance(cell * 1.7 + id))) * (0.08 + 0.75 * pow(chance(cell + 4.0), 2.0));
      vec3 shade = vec3(0.012, 0.016, 0.045) * (abs(side.x) > 0.5 ? 0.6 : 1.2) + room * pane * abs(late - change) * (1.0 - step(0.5, abs(side.y)));
      vec3 trim = fract(id * 5.3) > 0.5 ? neon : pink; float lined = step(0.62, fract(id * 11.9));
      shade += trim * lined * smoothstep(0.09, 0.02, abs(top - 0.2)) * 1.6;
      gl_FragColor = vec4(mix(shade, haze, smoothstep(28.0, 100.0, far) * 0.85), 1.0);
    }`,
};
const SKY = {
  vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `${HASH} varying vec2 at; uniform float time; uniform vec3 high; uniform vec3 low; uniform vec3 glow; uniform vec3 moon;
    void main() {
      float up = clamp((at.y - 0.46) * 3.2, 0.0, 1.0); vec3 sky = mix(glow, low, smoothstep(0.0, 0.3, up)); sky = mix(sky, high, smoothstep(0.2, 0.95, up));
      vec2 star = floor(at * vec2(700.0, 380.0)); sky += vec3(0.8) * step(0.9985, chance(star)) * up * (0.6 + 0.4 * sin(time * 2.0 + star.x));
      vec2 away = (at - vec2(0.41, 0.585)) * vec2(1.85, 1.0); float disc = length(away); sky += moon * (smoothstep(0.034, 0.0325, disc) * (0.75 + 0.25 * chance(floor(away * 260.0))) + 0.16 * smoothstep(0.13, 0.0, disc));
      gl_FragColor = vec4(sky, 1.0);
    }`,
};
const colours = (names: Record<string, string>) => Object.fromEntries(Object.entries(names).map(([name, value]) => [name, { value: new Color(value) }]));

interface Car { x: number; y: number; z: number; speed: number; size: number }
export class City {
  private towers: InstancedMesh<BoxGeometry, ShaderMaterial>; private sky: Mesh<PlaneGeometry, ShaderMaterial>; private traffic: InstancedMesh<BoxGeometry, MeshBasicMaterial>; private cars: Car[]; private body = new Object3D();
  constructor(scene: Scene) {
    const next = numbers(20_70), at = new Matrix4(), lots = new Float32Array(TOWERS), box = new BoxGeometry(1, 1, 1);
    this.towers = new InstancedMesh(box, new ShaderMaterial({ ...TOWER, uniforms: { time: { value: 0 }, ...colours({ haze: CITY.haze, warm: CITY.warm, cool: CITY.cool, neon: CITY.neon, pink: CITY.pink }) } }), TOWERS);
    for (let i = 0; i < TOWERS; i++) {
      const deep = next(), z = NEAR_Z - deep * DEEP, wide = 2.6 + next() * 4.2, high = FLOOR * -1 + (next() ** 1.7) * (9 + deep * 17) - 5 + deep * 4; lots[i] = next();
      at.makeScale(wide, high, 2.6 + next() * 4); at.setPosition((next() - 0.5) * (WIDE * (0.45 + deep * 0.75)) - 5, FLOOR + high / 2, z); this.towers.setMatrixAt(i, at);
    }
    box.setAttribute("lot", new InstancedBufferAttribute(lots, 1)); this.towers.frustumCulled = false;
    this.sky = new Mesh(new PlaneGeometry(260, 140), new ShaderMaterial({ ...SKY, depthWrite: false, uniforms: { time: { value: 0 }, ...colours({ high: CITY.high, low: CITY.low, glow: CITY.glow, moon: CITY.moon }) } })); this.sky.position.set(-5, 6, -92); this.sky.renderOrder = -1;
    this.traffic = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ blending: AdditiveBlending, transparent: true, depthWrite: false }), CARS); this.traffic.instanceMatrix.setUsage(DynamicDrawUsage); this.traffic.frustumCulled = false;
    // Cars keep to a few roads in the air, each with its own height, depth and direction.
    this.cars = Array.from({ length: CARS }, (_, i) => { const road = i % 7, way = road % 2 ? 1 : -1; this.traffic.setColorAt(i, new Color(way > 0 ? CITY.head : CITY.tail).multiplyScalar(2.4)); return { x: next() * SPAN, y: -2.6 + road * 1.15 + next() * 0.18, z: -13 - road * 4.6 - next() * 1.4, speed: way * (3.2 + road * 0.7 + next() * 1.4), size: 0.3 + next() * 0.45 }; });
    scene.add(this.sky, this.towers, this.traffic);
  }
  tick(now: number) {
    const t = now / 1000; this.towers.material.uniforms.time.value = this.sky.material.uniforms.time.value = t % 5000;
    this.cars.forEach((car, i) => { this.body.position.set(((car.x + car.speed * t) % SPAN + SPAN) % SPAN - SPAN / 2 - 5, car.y + Math.sin(t * 0.7 + i) * 0.05, car.z); this.body.scale.set(car.size, 0.045, 0.045); this.body.updateMatrix(); this.traffic.setMatrixAt(i, this.body.matrix); });
    this.traffic.instanceMatrix.needsUpdate = true;
  }
  dispose() { this.towers.material.dispose(); this.sky.material.dispose(); this.traffic.material.dispose(); this.towers.dispose(); this.traffic.dispose(); }
}
