// Reads the café's files: people, movements, furniture and pictures, from this app and nowhere else.
// Models carry no pictures inside, because three.js would open those through a blob the app's
// content policy refuses; each picture is its own file, matched to a material by name.
import { AnimationClip, LoadingManager, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture, type Object3D } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const FILES = import.meta.glob("./art/*.{glb,webp}", { query: "?url&no-inline", import: "default", eager: true }) as Record<string, string>;
const urlOf = (name: string) => FILES[`./art/${name}`];
export const has = (name: string) => Object.hasOwn(FILES, `./art/${name}`);

export interface Art { person(id: string): Object3D; room: Object3D; clips: Map<string, AnimationClip>; picture(name: string, options?: { colour?: boolean; repeat?: [number, number] }): Texture; dispose(): void }

/** One shared source of pictures: the same file under two repeats is decoded once. */
class Pictures {
  private bitmaps = new Map<string, ImageBitmap>();
  private textures = new Map<string, Texture>();
  async load(name: string, signal: AbortSignal) {
    const response = await fetch(urlOf(name), { signal });
    if (!response.ok) throw new Error(`${name} did not load`);
    const bitmap = await createImageBitmap(await response.blob());
    if (signal.aborted) { bitmap.close(); signal.throwIfAborted(); }
    this.bitmaps.set(name, bitmap);
  }
  get(name: string, { colour = true, repeat = [1, 1] }: { colour?: boolean; repeat?: [number, number] } = {}): Texture {
    const key = `${name}|${repeat}`, kept = this.textures.get(key);
    if (kept) return kept;
    const bitmap = this.bitmaps.get(`${name}.webp`); if (!bitmap) throw new Error(`The café has no picture called ${name}`);
    const texture = new Texture(bitmap);
    texture.flipY = false; texture.wrapS = texture.wrapT = RepeatWrapping; texture.repeat.set(...repeat); texture.anisotropy = 4;
    texture.colorSpace = colour ? SRGBColorSpace : NoColorSpace; texture.needsUpdate = true;
    this.textures.set(key, texture); return texture;
  }
  dispose() { this.textures.forEach((texture) => texture.dispose()); this.bitmaps.forEach((bitmap) => bitmap.close()); this.textures.clear(); this.bitmaps.clear(); }
}

/** Everything or an error: half a café is not shown. `onProgress` counts files, 0 to 1. */
export async function loadArt(signal: AbortSignal, onProgress: (done: number) => void): Promise<Art> {
  const names = Object.keys(FILES).map((path) => path.slice("./art/".length)), pictures = new Pictures(), models = new Map<string, { scene: Object3D; animations: AnimationClip[] }>();
  const loader = new GLTFLoader(new LoadingManager());
  let done = 0;
  try {
    await Promise.all(names.map(async (name) => {
      if (name.endsWith(".webp")) await pictures.load(name, signal);
      else {
        const response = await fetch(urlOf(name), { signal });
        if (!response.ok) throw new Error(`${name} did not load`);
        models.set(name, await loader.parseAsync(await response.arrayBuffer(), ""));
      }
      onProgress(++done / names.length);
    }));
    signal.throwIfAborted();
  } catch (error) { pictures.dispose(); throw error; }
  return {
    person: (id) => models.get(`person_${id}.glb`)!.scene, room: models.get("room.glb")!.scene,
    clips: new Map(["clips.glb", "fun.glb"].flatMap((name) => models.get(name)!.animations.map((clip) => [clip.name, clip] as const))),
    picture: (name, options) => pictures.get(name, options), dispose: () => pictures.dispose(),
  };
}
