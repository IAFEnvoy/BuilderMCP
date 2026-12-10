import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { applyTexture, buildGeometry } from '../src/model-geometry.js';
import { BlockCatalog } from '../src/resource-pack.js';

const base = 'test:block/base';
const overlay = 'test:block/overlay';
const catalog = new BlockCatalog();
catalog.textures.set(base, {});
catalog.textures.set(overlay, {});
const modelOf = (...elements) => ({ namespace: 'test', textures: {}, elements });

function brightness(part, flatLight = false) {
  const [{ geometry }] = buildGeometry(catalog, part, undefined, flatLight);
  const { color } = geometry.attributes;
  const values = Array.from({ length: color.count / 4 }, (_, index) =>
    Math.round(color.getX(index * 4) * 100) / 100);
  geometry.dispose();
  return values;
}

test('plant lighting uses the world direction override on both sides of a rotated plane', () => {
  const plane = {
    from: [0.8, 0, 8], to: [15.2, 16, 8],
    rotation: { origin: [8, 8, 8], axis: 'y', angle: 45, rescale: true },
    faces: { north: { texture: base }, south: { texture: base } },
  };
  assert.notDeepEqual(brightness({ model: modelOf(plane) }), [0.99, 0.99]);

  const modern = { model: modelOf({ ...plane, shade_direction_override: 'up' }), x: 90 };
  assert.deepEqual(brightness(modern), [0.99, 0.99]);
  assert.deepEqual(brightness(modern, true), [1, 1]);
  assert.deepEqual(brightness({ model: modelOf({ ...plane, shade: false }) }), [1, 1]);
});

test('coincident overlays get a depth bias and the back of a plane keeps its original depth', () => {
  const model = modelOf(
    { from: [0, 0, 0], to: [16, 16, 16], faces: { south: { texture: base } } },
    { from: [0, 0, 16], to: [16, 16, 16], faces: { north: { texture: overlay }, south: { texture: overlay } } },
  );
  const batches = buildGeometry(catalog, { model });
  const [baseFace, back, front] = batches;
  assert.equal(batches.length, 3);
  assert.equal(baseFace.depthLayer ?? 0, 0);
  assert.equal(back.depthLayer ?? 0, 0);
  assert.equal(front.depthLayer, 1);
  assert.deepEqual(front.geometry.attributes.position.array, baseFace.geometry.attributes.position.array);

  const material = new THREE.MeshBasicMaterial();
  const texture = new THREE.Texture();
  applyTexture({ material, texture, depthLayer: front.depthLayer }, { translucent: false });
  assert.equal(material.polygonOffset, true);
  assert.equal(material.polygonOffsetUnits, -1);
  assert.equal(material.depthWrite, true);
  for (const { geometry } of batches) geometry.dispose();
  material.dispose();
  texture.dispose();
});
