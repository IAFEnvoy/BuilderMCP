import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CHUNK_SIZE, mergeChunkMesh } from '../src/chunk-mesh.js';
import { Viewport } from '../src/viewport.js';

function quad() {
  const geometry = new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 1);
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(12).fill(1), 3));
  return geometry;
}

test('merged chunk meshes keep texture layers and local cell coordinates for picking', () => {
  const geometry = quad();
  const material = new THREE.MeshBasicMaterial();
  const mesh = mergeChunkMesh([
    { geometry, cells: [[-16, 0, 0]], source: { layer: { index: 3 } } },
    { geometry, cells: [[-10, 1, 2]], source: { layer: { index: 7 } } },
  ], material, [-16, 0, 0]);
  assert.deepEqual([...mesh.geometry.getAttribute('textureLayer').array], [3, 3, 3, 3, 7, 7, 7, 7]);
  assert.deepEqual([...mesh.userData.faceCells], [0, 0, 294, 294]);

  const group = new THREE.Group();
  group.add(mesh);
  group.updateMatrixWorld(true);
  group.userData.bounds = new THREE.Box3().setFromObject(group);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  camera.position.set(-9.5, 1.5, 10);
  const view = {
    canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }) },
    camera, raycaster: new THREE.Raycaster(), views: new Map([['-1,0,0', group]]),
    updateMarkers() {}, markers: new Set(),
  };
  assert.deepEqual(Viewport.prototype.pick.call(view, 100, 100), { cell: [-10, 1, 2], place: [-10, 1, 3] });
  mesh.geometry.dispose();
  material.dispose();
  geometry.dispose();
});

test('a merged mesh switches to 32-bit indices before the reserved 16-bit index', () => {
  const geometry = quad();
  const cells = Array.from({ length: CHUNK_SIZE ** 3 }, (_, i) => [
    i % CHUNK_SIZE, Math.floor(i / CHUNK_SIZE ** 2), Math.floor(i / CHUNK_SIZE) % CHUNK_SIZE,
  ]);
  const material = new THREE.MeshBasicMaterial();
  const entries = Array.from({ length: 4 }, (_, index) => ({ cells, geometry, source: { layer: { index } } }));
  const mesh = mergeChunkMesh(entries, material, [0, 0, 0]);
  assert.equal(mesh.geometry.getAttribute('position').count, 65_536);
  assert.ok(mesh.geometry.index.array instanceof Uint32Array);
  assert.ok(mesh.geometry.index.array.includes(65_535));
  mesh.geometry.dispose();
  material.dispose();
  geometry.dispose();
});
