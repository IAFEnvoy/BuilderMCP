import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGeometry, faceNeighbors, modelOcclusion } from '../src/model-geometry.js';
import { BlockCatalog } from '../src/resource-pack.js';
import { cellKey } from '../src/scene.js';
import { Viewport } from '../src/viewport.js';

const directionNames = ['down', 'up', 'north', 'south', 'west', 'east'];
const sprite = 'test:block/panel';
const catalog = new BlockCatalog();
catalog.textures.set(sprite, {});
const box = (from, to, names = directionNames) => ({
  from, to,
  faces: Object.fromEntries(names.map(face => [face, { cullface: face, texture: sprite }])),
});
const part = (element, y) => ({
  y, model: { namespace: 'test', textures: {}, elements: [element] },
});
const bit = offset => faceNeighbors.find(face => face.offset.every((value, axis) => value === offset[axis])).bit;

test('rotated boundary faces map to world neighbors while uncullable faces stay in the mesh', () => {
  const cube = box([0, 0, 0], [16, 16, 16]);
  delete cube.faces.up.cullface;
  const rotated = part(cube, 90);
  const west = bit([-1, 0, 0]);
  const up = bit([0, 1, 0]);
  const shape = modelOcclusion(catalog, rotated);
  assert.equal(shape.cullFaces.get(directionNames.indexOf('south')), west);
  assert.equal(shape.cullMask & up, 0);
  assert.equal(shape.hasUnculledFaces, true);
  assert.equal(shape.occluders[0].mask, 63);

  const patches = new Map([...shape.cullFaces].filter(([, bit]) => bit === west).map(([id]) => [id, false]));
  const [batch] = buildGeometry(catalog, rotated, undefined, false, patches);
  assert.equal(batch.geometry.getIndex().count / 3, 10);
  batch.geometry.dispose();
});

test('only closed opaque candidates spanning a whole cell boundary can hide a neighboring face', () => {
  const down = bit([0, -1, 0]);
  const slab = box([0, 0, 0], [16, 8, 16]);
  const slabShape = modelOcclusion(catalog, part(slab));
  assert.equal(slabShape.occluders[0].mask, down);
  assert.equal(slabShape.cullMask & bit([0, 1, 0]), 0);

  const open = box([0, 0, 0], [16, 16, 16], ['north']);
  assert.deepEqual(modelOcclusion(catalog, part(open)).occluders, []);
  assert.equal(modelOcclusion(catalog, part(slab, 45)).cullMask, 0);

  const glass = part(box([0, 0, 0], [16, 16, 16]));
  glass.model.textures.glass = { texture: sprite, forceTranslucent: true };
  glass.model.elements[0].faces.up.texture = '#glass';
  assert.deepEqual(modelOcclusion(catalog, glass).occluders, []);
});

test('removing a block at a chunk boundary rebuilds both sides after updating the cell', () => {
  const block = { pos: [-1, 5, 5], state: { name: 'test:panel' } };
  const key = cellKey(block.pos);
  const previous = new Map([[key, block]]);
  const chunks = new Map([['-1,0,0', previous]]);
  const rebuilt = [];
  const view = {
    catalog, chunks,
    rebuildChunk(chunk) {
      assert.equal(previous.has(key), false);
      rebuilt.push(chunk);
    },
  };

  Viewport.prototype.updateBlocks.call(view, new Map([[key, { before: block, after: null }]]), 'after');
  assert.deepEqual(rebuilt, ['-1,0,0', '0,0,0']);
});

test('a model can cull its slightly offset overlay without the overlay occluding neighbors', () => {
  const north = bit([0, 0, -1]);
  const overlay = box([0, 0, -0.002], [16, 16, -0.002], ['north']);
  const result = modelOcclusion(catalog, part(overlay));
  assert.equal(result.cullMask, north);
  assert.equal(result.hasUnculledFaces, false);
  assert.deepEqual(result.occluders, []);

  overlay.from[2] = overlay.to[2] = -1;
  assert.equal(modelOcclusion(catalog, part(overlay)).cullMask, 0);
});
