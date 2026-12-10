import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateJigsaw } from '../src/jigsaw-generation.js';
import { indexJigsawDirectory, jigsawResourceReader, readJigsawConfig } from '../src/jigsaw-resources.js';
import { encodeStructure } from '../src/structure.js';

const port = (pos, orientation, data) => ({
  pos, state: { name: 'minecraft:jigsaw', properties: { orientation } }, blockEntity: data,
});
const single = location => ({ element: { element_type: 'minecraft:single_pool_element', location }, weight: 1 });
const pool = (elements, fallback = 'minecraft:empty') => ({ fallback, elements });

function fixture() {
  const start = { size: [2, 1, 1], blocks: [
    { pos: [0, 0, 0], state: 'minecraft:stone' },
    port([1, 0, 0], 'east_up', { name: 'test:start', target: 'test:in', pool: 'test:middle', final_state: 'test:marker[facing=east]' }),
  ] };
  const middle = { size: [1, 1, 3], blocks: [
    port([0, 0, 0], 'north_up', { name: 'test:in', final_state: 'minecraft:oak_log[axis=z]' }),
    { pos: [0, 0, 1], state: 'minecraft:gold_block' },
    port([0, 0, 2], 'south_up', { target: 'test:end', pool: 'test:cap' }),
  ] };
  const cap = { size: [1, 1, 1], blocks: [port([0, 0, 0], 'south_up', { name: 'test:end', final_state: 'minecraft:bricks' })] };
  return {
    generation: { type: 'minecraft:jigsaw', start_pool: 'test:start', start_jigsaw_name: 'test:start', size: 1 },
    pools: { 'test:start': pool([single('test:start')]), 'test:middle': pool([single('test:middle')]),
      'test:cap': pool([], 'test:fallback'), 'test:fallback': pool([single('test:cap')]) },
    templates: { 'test:start': start, 'test:middle': middle, 'test:cap': cap },
  };
}

test('generates a deterministic rotated chain, replaces jigsaws, and tries the fallback at the depth boundary', async () => {
  const data = fixture();
  const custom = await readJigsawConfig(new File([JSON.stringify(data)], 'test.json'));
  const resources = jigsawResourceReader(null, custom);
  const options = { startTemplate: 'test:start', startConnector: [1, 0, 0], seed: '9223372036854775807' };
  const config = { ...data.generation, start_jigsaw_name: undefined };
  const result = await generateJigsaw(resources, config, options);
  assert.deepEqual(result, await generateJigsaw(resources, config, options));
  assert.deepEqual(result.pieces.map(piece => [piece.templates[0], piece.depth, piece.origin, piece.rotation]), [
    ['test:start', 0, [0, 0, 0], 0], ['test:middle', 1, [2, 0, 0], 270], ['test:cap', 2, [5, 0, 0], 90],
  ]);
  assert.deepEqual(result.project.blocks.find(block => block.pos[0] === 2).state, { name: 'minecraft:oak_log', properties: { axis: 'x' } });
  assert.deepEqual(result.project.blocks.find(block => block.pos[0] === 5).state, { name: 'minecraft:bricks' });
  const markers = await generateJigsaw(resources, config, { ...options, keepJigsaws: true });
  assert.equal(markers.project.blocks.filter(block => block.state.name === 'minecraft:jigsaw').length, 4);
  assert.equal((await generateJigsaw(resources, config, { ...options, depth: 0 })).pieces.length, 1);
  const anchored = await generateJigsaw(resources, data.generation, { depth: 0, origin: [7, 15, 3] });
  assert.deepEqual(anchored.project.blocks.find(block => block.state.name === 'test:marker').pos, [7, 15, 3]);
});

test('indexes modern and legacy directory layouts and reads native NBT templates', async () => {
  const data = fixture();
  const files = [];
  const put = (name, bytes) => files.push(Object.assign(new File([bytes], name.split('/').at(-1)), { webkitRelativePath: 'pack/data/test/' + name }));
  put('worldgen/structure/start.json', JSON.stringify(data.generation));
  for (const [id, value] of Object.entries(data.pools)) put('worldgen/template_pool/' + id.split(':')[1] + '.json', JSON.stringify(value));
  for (const [id, template] of Object.entries(data.templates)) {
    const blocks = template.blocks.map(block => ({ ...block, state: typeof block.state === 'string' ? { name: block.state } : block.state }));
    put((id === 'test:start' ? 'structures/' : 'structure/') + id.split(':')[1] + '.nbt',
      encodeStructure({ version: 1, name: id, dataVersion: 3955, blocks }, 'nbt'));
  }
  const directory = indexJigsawDirectory(files);
  const reader = jigsawResourceReader(directory);
  const result = await generateJigsaw(reader, await reader.generation('test:start'));
  assert.deepEqual(result.pieces.map(piece => piece.templates[0]), ['test:start', 'test:middle', 'test:cap']);
  assert.equal(result.project.dataVersion, 3955);
});

test('rejects a child outside its inward-facing parent volume and reports missing referenced pools', async () => {
  const data = fixture();
  data.templates['test:start'].size = [3, 1, 1];
  data.generation.max_distance_from_center = 16;
  const custom = await readJigsawConfig(new File([JSON.stringify(data)], 'collision.json'));
  const options = { startTemplate: 'test:start', startConnector: [1, 0, 0] };
  const result = await generateJigsaw(jigsawResourceReader(null, custom), data.generation, { ...options, origin: [1, 0, 0] });
  assert.equal(result.pieces.length, 1);
  assert.match(result.warnings.join('\n'), /1 个拼图连接/);
  custom.pools.delete('test:middle');
  const missing = await generateJigsaw(jigsawResourceReader(null, custom), data.generation, options);
  assert.match(missing.warnings.join('\n'), /缺少模板池：test:middle/);
});

test('expansion allows tall buildings above internal ports of shallow street templates', async () => {
  const data = {
    generation: { size: 1, use_expansion_hack: true },
    pools: { 'test:buildings': pool([single('test:house')]) },
    templates: {
      'test:street': { size: [4, 1, 3], blocks: [
        port([1, 0, 1], 'east_up', { target: 'test:door', pool: 'test:buildings' }),
      ] },
      'test:house': { size: [2, 4, 2], blocks: [
        port([0, 0, 0], 'west_up', { name: 'test:door' }),
        { pos: [1, 3, 1], state: 'minecraft:bricks' },
      ] },
    },
  };
  const custom = await readJigsawConfig(new File([JSON.stringify({
    ...data, generation: { ...data.generation, start_pool: 'test:unused' },
  })], 'streets.json'));
  const reader = jigsawResourceReader(null, custom);
  assert.equal((await generateJigsaw(reader, data.generation, { startTemplate: 'test:street' })).pieces.length, 2);
  assert.equal((await generateJigsaw(reader, { size: 1 }, { startTemplate: 'test:street' })).pieces.length, 1);
});
