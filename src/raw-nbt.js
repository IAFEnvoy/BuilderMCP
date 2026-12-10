import { blockEntityKind, extraBlockEntitySchema, readBlockEntity, writeBlockEntity } from './block-entities.js';
import { readVanillaFields, vanillaBlockEntityKind, writeVanillaFields } from './vanilla-block-entities.js';

const rawTagTypes = ['byte', 'short', 'int', 'long', 'float', 'double',
  'byte_array', 'string', 'list', 'compound', 'int_array', 'long_array'];
const limits = { byte: [-128, 127], short: [-32768, 32767], int: [-2147483648, 2147483647] };
const reserved = new Set(['x', 'y', 'z', 'Pos']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sortEntries = value => Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

function rawFloat(value) {
  return Object.is(value, -0) ? '-0' : Number.isFinite(value) ? value : String(value);
}

function checkCompound(tags, depth, budget) {
  if (!isObject(tags)) throw new Error('Raw NBT 需要一个包含命名标签的 JSON 对象。');
  return Object.fromEntries(sortEntries(tags).map(([key, tag]) => {
    checkString(key);
    return [key, checkTag(tag, depth + 1, budget)];
  }));
}

function checkString(value) {
  if (typeof value !== 'string') throw new Error('NBT string 标签需要字符串。');
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    bytes += c > 0 && c < 128 ? 1 : c < 2048 ? 2 : 3;
  }
  if (bytes > 65535) throw new Error('NBT 字符串超过 65535 字节。');
  return value;
}

function checkScalar(type, value) {
  if (Object.hasOwn(limits, type)) {
    const [min, max] = limits[type];
    if (Number.isInteger(value) && value >= min && value <= max) return value;
  } else if (type === 'long') {
    if (typeof value === 'string' && /^[+-]?[0-9]{1,19}$/.test(value)) {
      const integer = BigInt(value);
      if (integer >= -(1n << 63n) && integer < (1n << 63n)) return integer.toString();
    }
  } else if (type === 'float' || type === 'double') {
    if (['-0', 'NaN', 'Infinity', '-Infinity'].includes(value)) return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      const rounded = type === 'float' ? Math.fround(value) : value;
      if (Number.isFinite(rounded)) return rawFloat(rounded);
    }
  } else if (type === 'string') return checkString(value);
  throw new Error(`无效的 NBT ${type} 值。`);
}

function checkTag(tag, depth, budget) {
  if (depth > 64 || --budget.left < 0) throw new Error('Raw NBT 超过标签数量或嵌套深度上限。');
  if (!isObject(tag) || !Object.hasOwn(tag, 'value') || Object.keys(tag).length !== 2 ||
    !rawTagTypes.includes(tag.type)) throw new Error('每个 NBT 标签需要有效的 type 和 value。');
  const { type, value } = tag;
  if (type === 'compound') return { type, value: checkCompound(value, depth, budget) };
  if (type === 'list' || type.endsWith('_array')) {
    if (!Array.isArray(value) || value.length > budget.left) throw new Error(`无效或过长的 NBT ${type}。`);
    if (type === 'list') {
      const items = value.map(item => checkTag(item, depth + 1, budget));
      if (items.some(item => item.type !== items[0].type)) throw new Error('NBT list 的元素类型必须一致。');
      return { type, value: items };
    }
    budget.left -= value.length;
    return { type, value: value.map(item => checkScalar(type.split('_')[0], item)) };
  }
  return { type, value: checkScalar(type, value) };
}

export function editableNbt(tags) {
  const result = checkCompound(tags, 0, { left: 100_000 });
  if (Object.keys(result).some(key => reserved.has(key))) throw new Error('x、y、z 和 Pos 由结构坐标管理。');
  if (result.id?.type !== 'string' || !result.id.value.trim()) throw new Error('Raw NBT 需要非空的 string 类型 id 标签。');
  return result;
}

function plainToTag(value) {
  if (typeof value === 'number') return { type: 'int', value };
  if (typeof value === 'bigint') return { type: 'long', value: String(value) };
  if (typeof value === 'string') return { type: 'string', value };
  if (Array.isArray(value)) return { type: 'list', value: value.map(plainToTag) };
  return { type: 'compound', value: fromPlainNbt(value) };
}

function fromPlainNbt(value) {
  return Object.fromEntries(sortEntries(value).map(([key, item]) => [key, plainToTag(item)]));
}

function plainValue({ type, value }) {
  if (type === 'compound') return toPlainNbt(value);
  if (type === 'list') return value.map(plainValue);
  if (type === 'long') return BigInt(value);
  if (type === 'float' || type === 'double') return Number(value);
  return value;
}

export function toPlainNbt(tags) {
  return Object.fromEntries(Object.entries(tags).map(([key, tag]) => [key, plainValue(tag)]));
}

export function effectiveNbt(block, dataVersion, edition) {
  if (block.rawNbt?.edition === edition) return block.rawNbt.tags;
  const data = edition === 'java' ? writeBlockEntity(block.state, block.blockEntity, dataVersion) : null;
  return data ? fromPlainNbt(data) : null;
}

export function readStructuredEntity(block, version) {
  const { state, rawNbt, blockEntity } = block;
  const schema = extraBlockEntitySchema(state, version);
  const extra = readVanillaFields(schema, vanillaBlockEntityKind(state.name), rawNbt?.edition === 'java' ? rawNbt.tags : null, version);
  return Object.keys(extra).length ? { ...blockEntity, ...extra } : blockEntity;
}

function updateLegacyFields(state, tags, data, dataVersion) {
  const kind = blockEntityKind(state.name);
  if (!kind) return;
  const previous = readBlockEntity(state, toPlainNbt(tags));
  if (JSON.stringify(previous) === JSON.stringify(data)) return;
  const structured = writeBlockEntity(state, data, dataVersion);
  const fields = kind === 'banner' ? ['patterns', 'Patterns']
    : kind === 'chest' ? ['LootTable', 'LootTableSeed'] : Object.keys(structured ?? {}).filter(key => key !== 'id');
  for (const key of fields) delete tags[key];
  if (structured) {
    const { id, ...values } = fromPlainNbt(structured);
    Object.assign(tags, values);
    tags.id ??= id;
  }
}

export function updateStructuredNbt(state, rawNbt, { blockEntity, extra, clear }, version) {
  if (rawNbt && rawNbt.edition !== 'java') return rawNbt;
  if (!rawNbt && !Object.keys(extra).length) return undefined;
  const tags = { ...rawNbt?.tags };
  updateLegacyFields(state, tags, blockEntity, version);
  const budget = { left: 100_000 };
  writeVanillaFields(extraBlockEntitySchema(state, version), vanillaBlockEntityKind(state.name), tags, extra, clear, version,
    tag => checkTag(tag, 0, budget));
  if (!Object.keys(tags).length) return undefined;
  return { edition: 'java', tags: Object.fromEntries(sortEntries(tags)) };
}
