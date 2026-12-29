// One person: a real scanned figure, recorded movements blended into each other, and a moving jaw.
import { AnimationMixer, BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, Vector3, DoubleSide, type AnimationAction, type Object3D } from "three";
import type { Art } from "./art";
import type { Pause } from "./director";

/** Who plays whom: the lead, the one behind the bar, then a helper for each place in `SEATS`. */
export const LEAD_LOOK = "m112", BAR_LOOK = "m006", LOOKS = ["f007", "f012", "f117", "f018", "m004", "m023", "f017", "m007"];
export type Pose = "idle" | "work" | "talk" | "listen" | "sit" | "walk" | "wave" | "sad" | "bar" | Pause["pose"];
const BLEND_S = 0.35, JAW = 0.13, TURN = 7, X = new Vector3(0, 0, 1);
const HAND = 0.22;

export class Figure {
  readonly root = new Group();
  readonly head: Object3D;
  talking = false;
  private mixer: AnimationMixer; private jaw?: Object3D; private rest = new Quaternion(); private turned = new Quaternion();
  private now?: AnimationAction; private pose?: Pose; private materials: MeshStandardMaterial[] = [];

  private cup?: Mesh; private phone?: Mesh;

  constructor(private art: Art, private look: string) {
    const body = art.person(look); this.root.add(body); this.root.visible = false;
    body.traverse((node) => {
      const mesh = node as Mesh; if (!mesh.isMesh) return;
      mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false;
      mesh.material = this.dress((mesh.material as MeshStandardMaterial).name);
    });
    this.head = body.getObjectByName("Bip01_Head")!; this.jaw = body.getObjectByName("Bip01_MJaw");
    if (this.jaw) this.rest.copy(this.jaw.quaternion);
    this.mixer = new AnimationMixer(body);
    const hand = body.getObjectByName("Bip01_R_Hand"), hold = (mesh: Mesh) => { mesh.visible = false; hand?.add(mesh); this.materials.push(mesh.material as MeshStandardMaterial); return mesh; };
    // In centimetres, as the bones are.
    this.cup = hold(new Mesh(new CylinderGeometry(4, 3, 11, 18), new MeshStandardMaterial({ color: 0xf6f3ec, roughness: 0.75 }))); this.cup.position.set(9, 4, 0); this.cup.rotation.x = Math.PI / 2;
    this.phone = hold(new Mesh(new BoxGeometry(14, 0.8, 7), new MeshStandardMaterial({ color: 0x101214, roughness: 0.3, emissive: 0x4f7fa0, emissiveIntensity: 0.5 }))); this.phone.position.set(10, 3.5, 0);
  }
  private dress(name: string) {
    const part = name.split("_")[1], hair = part === "opacity";
    const material = new MeshStandardMaterial({ map: this.art.picture(name), roughness: part === "body" ? 0.85 : 0.58, ...(hair ? { alphaTest: 0.35, side: DoubleSide } : { normalMap: this.art.picture(`${name}_n`, { colour: false }) }) });
    this.materials.push(material); return material;
  }
  /** Room above the head for a raised hand, so a name does not cover it. */
  get reach() { return this.pose === "wave" ? HAND : 0; }
  play(pose: Pose, instant = false) {
    if (pose === this.pose) return;
    const clip = this.art.clips.get(`${this.look[0]}_${pose}`); if (!clip) return;
    const next = this.mixer.clipAction(clip).reset().setEffectiveWeight(1).play();
    // People in the same pose start at different moments of it, or a room breathes as one.
    // A hand seen without its movement is seen already up.
    this.cup!.visible = pose === "drink"; this.phone!.visible = pose === "phone";
    if (pose === "wave") next.time = instant ? clip.duration / 2 : 0;
    else if (pose !== "walk" && pose !== "laugh" && pose !== "drink") next.time = (this.look.charCodeAt(3) * 1.7) % clip.duration;
    if (this.now && !instant) next.crossFadeFrom(this.now, BLEND_S, false); else this.now?.stop();
    this.now = next; this.pose = pose;
  }
  place(x: number, z: number, face: number, dt: number) {
    this.root.visible = true; this.root.position.set(x, 0, z);
    const away = Math.atan2(Math.sin(face - this.root.rotation.y), Math.cos(face - this.root.rotation.y));
    this.root.rotation.y += dt ? away * Math.min(1, dt * TURN) : away;
  }
  hide() { this.root.visible = false; }
  tick(dt: number, now: number) {
    if (!this.root.visible) return;
    this.mixer.update(dt);
    if (this.jaw) this.jaw.quaternion.copy(this.rest).multiply(this.turned.setFromAxisAngle(X, this.talking ? -(0.5 + 0.5 * Math.sin(now * 0.017 + Math.sin(now * 0.0053) * 2)) * JAW : 0));
  }
  dispose() { this.mixer.stopAllAction(); this.mixer.uncacheRoot(this.mixer.getRoot()); this.materials.forEach((material) => material.dispose()); }
}
