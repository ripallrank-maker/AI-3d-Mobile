import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { buildGeometry, objectMatrix, type SceneDoc } from '@ai3d/shared';

// GLTFExporter reads its blobs through FileReader, which Node does not have.
class NodeFileReader {
  result: ArrayBuffer | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(blob: Blob) {
    void blob.arrayBuffer().then((buffer) => {
      this.result = buffer;
      this.onloadend?.();
    });
  }
}
(globalThis as { FileReader?: unknown }).FileReader ??= NodeFileReader;

export async function exportGlb(doc: SceneDoc): Promise<Buffer> {
  const scene = new THREE.Scene();
  for (const o of doc.objects) {
    if (!o.visible) continue;
    const m = o.material;
    const geometry = buildGeometry(o.geometry);
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color: m.color,
        emissive: m.emissive,
        metalness: m.metalness,
        roughness: m.roughness,
        opacity: m.opacity,
        transparent: m.opacity < 1,
        side: THREE.DoubleSide,
        vertexColors: geometry.hasAttribute('color'),
      }),
    );
    mesh.name = o.name;
    objectMatrix(o).decompose(mesh.position, mesh.quaternion, mesh.scale);
    scene.add(mesh);
  }
  const out = await new GLTFExporter().parseAsync(scene, { binary: true });
  return Buffer.from(out as ArrayBuffer);
}
