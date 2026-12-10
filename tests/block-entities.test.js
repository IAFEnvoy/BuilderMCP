import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editorMcp } from '../src/editor-mcp.js';
import { BuildScene, emptyProject } from '../src/scene.js';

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

test('schema tools validate structured values and preserve unrelated raw tags in saved snapshots and history', async () => {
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
  assert.deepEqual(changed.blockEntity, { ...data, items: typedNbt.Items.value.map(item => item.value) });
  assert.deepEqual(changed.rawNbt.Items, typedNbt.Items);
  assert.deepEqual(changed.rawNbt.Custom, typedNbt.Custom);
  assert.deepEqual(changed.rawNbt.LootTableSeed, { type: 'long', value: data.lootTableSeed });
  assert.deepEqual((await call('list_blocks', { from: pos, to: pos })).items[0], { pos, state, blockEntity: data, hasRawNbt: true });
  assert.deepEqual(JSON.parse(JSON.stringify(scene.snapshot().blocks[0])),
    { pos, state, blockEntity: data, rawNbt: { edition: 'java', tags: changed.rawNbt } });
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

test('vanilla sign settings round-trip through typed NBT and preserve other text and tags', async () => {
  const state = 'minecraft:oak_sign';
  for (const [dataVersion, kind] of [[3337, 'legacy'], [3955, 'json'], [5023, 'literal']]) {
    const scene = new BuildScene(emptyProject(dataVersion));
    const call = editorMcp(() => scene, {
      access: () => 'read_write', edition: () => 'java', catalog: () => ({ state: name => ({ name }) }), status() {},
    });
    const { schema } = await call('get_block_entity_schema', { block_id: state });
    assert.equal(Boolean(schema.properties.backText), kind !== 'legacy');
    const blockEntity = { frontText: [' 你好 🧱 ', '', '三', ''], frontGlowing: true };
    if (kind !== 'legacy') Object.assign(blockEntity, { backText: ['Back', '', '', ''], waxed: true });
    await call('set_blocks', { blocks: [{ pos, state, blockEntity }] });
    const written = await call('get_block_entity', { pos, include_raw: true });
    assert.deepEqual(written.blockEntity, blockEntity);
    const firstLine = kind === 'legacy' ? written.rawNbt.Text1 : written.rawNbt.front_text.value.messages.value[0];
    assert.equal(firstLine.value, kind === 'literal' ? ' 你好 🧱 ' : '{"text":" 你好 🧱 "}');
    if (kind !== 'legacy') {
      written.rawNbt.front_text.value.messages.value = written.rawNbt.front_text.value.messages.value.map((message, index) => {
        if (kind === 'literal') return { type: 'compound', value: { text: message, ...(index === 2 && { color: { type: 'string', value: 'red' } }) } };
        return index === 2 ? { type: 'string', value: '{"text":"三","color":"red"}' } : message;
      });
      written.rawNbt.Custom = { type: 'long', value: '9223372036854775807' };
      await call('set_raw_block_entity_nbt', { pos, nbt: written.rawNbt });
      const rich = written.rawNbt.front_text.value.messages.value[2];
      await call('set_block_entity', { pos, data: { frontText: ['updated', '', '', ''] } });
      const changed = await call('get_block_entity', { pos, include_raw: true });
      assert.deepEqual(changed.rawNbt.front_text.value.messages.value[2], rich);
      assert.deepEqual(changed.rawNbt.back_text, written.rawNbt.back_text);
      assert.deepEqual(changed.rawNbt.Custom, written.rawNbt.Custom);
    }
  }
});

test('container inventory edits keep legacy loot settings and reject invalid nested tags', async () => {
  const scene = new BuildScene(emptyProject());
  const call = editorMcp(() => scene, { access: () => 'read_write', edition: () => 'java' });
  const loot = { lootTable: 'fixture:loot', lootTableSeed: '42' };
  scene.setBlocks([{ pos, state, blockEntity: loot }]);
  const items = typedNbt.Items.value.map(item => item.value);
  await call('set_block_entity', { pos, data: { items } });
  const saved = await call('get_block_entity', { pos, include_raw: true });
  assert.deepEqual(saved.blockEntity, { ...loot, items });
  assert.deepEqual(saved.rawNbt.Items, typedNbt.Items);
  await assert.rejects(call('set_block_entity', { pos, data: { items: [{ Slot: { type: 'byte', value: 128 } }] } }), /NBT byte/);
  assert.deepEqual(await call('get_block_entity', { pos, include_raw: true }), saved);
});
