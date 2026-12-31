import type { ExpoWebGLRenderingContext } from 'expo-gl';
import * as THREE from 'three';
import { buildGeometry, fitDistance, objectMatrix, sceneBounds, type SceneDoc, type SceneObject } from '@ai3d/shared';

const FOV = 45;
const START = { yaw: 0.7, pitch: 0.45 };

/** Draws a SceneDoc and lets the user look around. It never changes the document. */
export class SceneView {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  private ambient = new THREE.HemisphereLight('#ffffff', '#8a8f9c', 1);
  private sun = new THREE.DirectionalLight();
  private grid = new THREE.GridHelper(1, 20, '#7d8596', '#565d6b');
  private outline = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#ff9d3d'));
  private meshes = new Map<string, { object: SceneObject; mesh: THREE.Mesh }>();
  private bounds = new THREE.Box3();
  private frame: number | null = null;
  private size = { width: 1, height: 1 };
  /** Pixels at the bottom hidden behind a panel. */
  private covered = 0;

  private yaw = START.yaw;
  private pitch = START.pitch;
  private distance = 5;
  private target = new THREE.Vector3();
  /** Follow the growing scene until the user takes over the camera. */
  private autoFit = true;

  constructor(private gl: ExpoWebGLRenderingContext, private onError: (e: unknown) => void) {
    // On a phone there is no canvas element; three only needs these few members of one.
    const canvas = (gl as { canvas?: HTMLCanvasElement }).canvas ?? {
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
      style: {},
      addEventListener() {},
      removeEventListener() {},
    };
    this.renderer = new THREE.WebGLRenderer({ canvas: canvas as HTMLCanvasElement, context: gl as unknown as WebGL2RenderingContext });
    const gridMaterial = this.grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.45;
    this.outline.visible = false;
    this.scene.add(this.ambient, this.sun, this.grid, this.outline);
  }

  /** Size in physical pixels. */
  resize(width: number, height: number) {
    if (width < 1 || height < 1) return;
    this.size = { width, height };
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    if (this.autoFit) this.fit();
    this.invalidate();
  }

  /** Centre the picture in what is left above a panel. In physical pixels. */
  setCovered(pixels: number) {
    this.covered = Math.max(0, Math.min(pixels, this.size.height * 0.7));
    if (this.autoFit) this.fit();
    this.invalidate();
  }

  setDoc(doc: SceneDoc) {
    const seen = new Set<string>();
    for (const o of doc.objects) {
      seen.add(o.id);
      const old = this.meshes.get(o.id);
      if (old?.object === o) continue;
      const mesh = old?.mesh ?? new THREE.Mesh(undefined, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
      if (!old || JSON.stringify(old.object.geometry) !== JSON.stringify(o.geometry)) {
        mesh.geometry.dispose();
        mesh.geometry = buildGeometry(o.geometry);
      }
      objectMatrix(o).decompose(mesh.position, mesh.quaternion, mesh.scale);
      const m = mesh.material as THREE.MeshStandardMaterial;
      m.color.set(o.material.color);
      m.emissive.set(o.material.emissive);
      m.roughness = o.material.roughness;
      const painted = mesh.geometry.hasAttribute('color');
      if (m.vertexColors !== painted) {
        m.vertexColors = painted;
        m.needsUpdate = true;
      }
      // Without an environment map a full metal has nothing to reflect and turns black.
      m.metalness = o.material.metalness * 0.4;
      m.opacity = o.material.opacity;
      m.depthWrite = o.material.opacity >= 1;
      if (m.transparent !== o.material.opacity < 1) {
        m.transparent = o.material.opacity < 1;
        m.needsUpdate = true;
      }
      mesh.visible = o.visible;
      mesh.userData.id = o.id;
      this.meshes.set(o.id, { object: o, mesh });
      this.scene.add(mesh);
    }
    for (const [id, { mesh }] of this.meshes) {
      if (seen.has(id)) continue;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      this.meshes.delete(id);
    }

    const env = doc.environment;
    this.scene.background = new THREE.Color(env.background);
    this.ambient.intensity = env.ambientIntensity;
    this.sun.intensity = env.sunIntensity;
    this.sun.color.set(env.sunColor);
    this.sun.position.set(...env.sunPosition);

    this.bounds = sceneBounds(doc);
    const span = this.bounds.isEmpty() ? 2 : this.bounds.getSize(new THREE.Vector3()).length();
    // Whole powers of ten keep the grid squares at a readable size.
    this.grid.scale.setScalar(2 * 10 ** Math.ceil(Math.log10(span)));
    if (this.autoFit) this.fit();
    this.invalidate();
  }

  select(id: string | null) {
    const mesh = id ? this.meshes.get(id)?.mesh : undefined;
    this.outline.visible = !!mesh?.visible;
    if (mesh) this.outline.box.setFromObject(mesh, true);
    this.invalidate();
  }

  /** Coordinates from 0 to 1, from the top left. */
  pick(x: number, y: number): string | null {
    this.placeCamera();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), this.camera);
    const visible = [...this.meshes.values()].map((e) => e.mesh).filter((m) => m.visible);
    return ray.intersectObjects(visible, false)[0]?.object.userData.id ?? null;
  }

  orbit(dx: number, dy: number) {
    this.autoFit = false;
    this.yaw -= dx * 0.008;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.008, -1.55, 1.55);
    this.invalidate();
  }

  /** dx, dy as fractions of the view height. */
  pan(dx: number, dy: number) {
    this.autoFit = false;
    this.placeCamera();
    const height = 2 * this.distance * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.target.addScaledVector(right, -dx * height).addScaledVector(up, dy * height);
    this.invalidate();
  }

  zoom(factor: number) {
    this.autoFit = false;
    this.distance = THREE.MathUtils.clamp(this.distance / factor, 0.01, 100_000);
    this.invalidate();
  }

  resetCamera() {
    this.autoFit = true;
    this.yaw = START.yaw;
    this.pitch = START.pitch;
    this.fit();
    this.invalidate();
  }

  dispose() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = -1; // Blocks any later invalidate().
    for (const { mesh } of this.meshes.values()) mesh.geometry.dispose();
    this.renderer.dispose();
  }

  private fit() {
    const box = this.bounds.isEmpty()
      ? new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1))
      : this.bounds;
    box.getCenter(this.target);
    const { width, height } = this.size;
    const free = height - this.covered;
    // The free part sees a smaller angle than the whole view, so step back in proportion.
    this.distance = fitDistance(box, FOV, width / free) * (height / free) * 1.1;
  }

  private placeCamera() {
    const flat = Math.cos(this.pitch) * this.distance;
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * flat,
      this.target.y + Math.sin(this.pitch) * this.distance,
      this.target.z + Math.cos(this.yaw) * flat,
    );
    this.camera.near = this.distance / 100;
    this.camera.far = this.distance * 100;
    const { width, height } = this.size;
    this.camera.setViewOffset(width, height, 0, this.covered / 2, width, height);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  /** Draw once, on the next frame. An idle scene costs no battery. */
  private invalidate() {
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      try {
        this.placeCamera();
        this.renderer.render(this.scene, this.camera);
        this.gl.endFrameEXP();
      } catch (e) {
        this.onError(e);
      }
    });
  }
}
