// Light that spills: anything brighter than white blooms. The first thing dropped on a slow computer.
import { HalfFloatType, Vector2, WebGLRenderTarget, type Camera, type Scene, type WebGLRenderer } from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

const STRENGTH = 0.24, RADIUS = 0.4, OVER = 1.15, SMOOTHING = 4;
export class Glow {
  private composer: EffectComposer; private bloom = new UnrealBloomPass(new Vector2(1, 1), STRENGTH, RADIUS, OVER); private out = new OutputPass();
  constructor(renderer: WebGLRenderer, scene: Scene, camera: Camera) {
    this.composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: SMOOTHING })); this.composer.setPixelRatio(renderer.getPixelRatio());
    this.composer.addPass(new RenderPass(scene, camera)); this.composer.addPass(this.bloom); this.composer.addPass(this.out);
  }
  resize(width: number, height: number) { this.composer.setSize(width, height); }
  draw() { this.composer.render(); }
  dispose() { this.bloom.dispose(); this.out.dispose(); this.composer.dispose(); }
}
