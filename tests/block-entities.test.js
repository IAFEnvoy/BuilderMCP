import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editorMcp } from '../src/editor-mcp.js';
import { BuildScene, emptyProject } from '../src/scene.js';
import { decodeStructure, encodeStructure } from '../src/structure.js';

const pos = [2, 1, 3];
const state = { name: 'minecraft:chest' };
const typedNbt = {
  id: { type: 'string', value: 'minecraft:chest' },
  Items: { type: 'list', value: [{ type: 'compound', value: {
    Slot: { type: 'byte', value: 0 }, count: { type: 'int', value: 1 }, id: { type: 'string', value: 'minecraft:stone' },
  } }] },
  Custom: { type: 'compound', value: {
    bytes: { type: 'byte_array', value: [-128, 127] },
    ints: { type: 'int_array', value: [-2147483648, 2147483647] },
    longs: { type: 'long_array', value: ['-9223372036854775808', '9223372036854775807'] },
    short: { type: 'short', value: -200 },
    float: { type: 'float', value: '-0' },
    double: { type: 'double', value: 0.125 },
  } },
};

test('schema tools validate structured values and preserve unrelated raw tags through history and Java exports', async () => {
  const scene = new BuildScene(emptyProject());
  scene.setBlocks([{ pos, state }]);
  let access = 'read_only';
  const call = editorMcp(() => scene, { access: () => access, edition: () => 'java' });
  const { schema } = await call('get_block_entity_schema', { block_id: state.name });
  assert.equal(schema.properties.lootTableSeed.format, 'int64');
  await assert.rejects(call('set_raw_block_entity_nbt', { pos, nbt: typedNbt }), /read-only/);
  access = 'read_write';
  await call('set_raw_block_entity_nbt', { pos, nbt: typedNbt });
  const before = await call('get_block_entity', { pos, include_raw: true });
  await assert.rejects(call('set_block_entity', { pos, data: { lootTable: 'fixture:loot', extra: 'bad' } }), /Schema/);
  await assert.rejects(call('set_raw_block_entity_nbt', { pos, nbt: { ...typedNbt, x: { type: 'int', value: 9 } } }), /Pos/);
  await assert.rejects(call('set_raw_block_entity_nbt', { pos, nbt: { ...typedNbt, list: {
    type: 'list', value: [{ type: 'byte', value: 1 }, { type: 'int', value: 2 }],
  } } }), /类型必须一致/);
  assert.deepEqual(await call('get_block_entity', { pos, include_raw: true }), before);

  const data = { lootTable: 'fixture:loot', lootTableSeed: '9223372036854775807' };
  await call('set_block_entity', { pos, data });
  const changed = await call('get_block_entity', { pos, include_raw: true });
  assert.deepEqual(changed.blockEntity, data);
  assert.deepEqual(changed.rawNbt.Items, typedNbt.Items);
  assert.deepEqual(changed.rawNbt.Custom, typedNbt.Custom);
  assert.deepEqual(changed.rawNbt.LootTableSeed, { type: 'long', value: data.lootTableSeed });
  assert.deepEqual((await call('list_blocks', { from: pos, to: pos })).items[0], { pos, state, blockEntity: data, hasRawNbt: true });
  for (const format of ['nbt', 'litematic']) {
    const saved = encodeStructure(scene.snapshot(), format, { preserveOrigin: true });
    const reopened = await decodeStructure(saved, format);
    assert.deepEqual(JSON.parse(JSON.stringify(reopened.blocks[0])),
      { pos, state, blockEntity: data, rawNbt: { edition: 'java', tags: changed.rawNbt } });
  }
  scene.selectBox(pos, pos);
  scene.copySelection();
  const copy = [4, 2, 6];
  scene.pasteSelection(copy);
  assert.deepEqual((await call('get_block_entity', { pos: copy, include_raw: true })).rawNbt, changed.rawNbt);
  scene.undo();
  await call('set_block_entity', { pos, data: null });
  assert.deepEqual((await call('get_block_entity', { pos, include_raw: true })).rawNbt, typedNbt);
  scene.undo();
  assert.deepEqual(await call('get_block_entity', { pos, include_raw: true }), changed);
});
