import legacyPatterns from './banner-patterns.json' with { type: 'json' };
import schemas from './block-entity-schemas.json' with { type: 'json' };
import { vanillaBlockEntityKind, vanillaSchema } from './vanilla-block-entities.js';

export const DYE_COLORS = {
  white: 0xf9fffe, orange: 0xf9801d, magenta: 0xc74ebd, light_blue: 0x3ab3da,
  yellow: 0xfed83d, lime: 0x80c71f, pink: 0xf38baa, gray: 0x474f52,
  light_gray: 0x9d9d97, cyan: 0x169c9c, purple: 0x8932b8, blue: 0x3c44aa,
  brown: 0x835432, green: 0x5e7c16, red: 0xb02e26, black: 0x1d1d21,
};
export const MAX_BANNER_LAYERS = schemas.banner.properties.patterns.maxItems;
export const JIGSAW_ORIENTATIONS = [
  'north_up', 'east_up', 'south_up', 'west_up',
  'up_north', 'up_east', 'up_south', 'up_west', 'down_north', 'down_east', 'down_south', 'down_west',
];
const dyes = Object.keys(DYE_COLORS);
const legacyIds = new Map(Object.entries(legacyPatterns).map(([id, name]) => ['minecraft:' + name, id]));
const resourceId = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;
const qualified = id => id.includes(':') ? id : 'minecraft:' + id;

export function bannerColor(name) {
  const match = /^minecraft:([a-z_]+?)(?:_wall)?_banner$/.exec(name);
  return match && Object.hasOwn(DYE_COLORS, match[1]) ? match[1] : null;
}

export function blockEntityKind(name) {
  if (name === 'minecraft:jigsaw') return 'jigsaw';
  if (bannerColor(name)) return 'banner';
  if (name === 'minecraft:chest' || name === 'minecraft:trapped_chest' ||
    /^minecraft:(?:waxed_)?(?:(?:exposed|weathered|oxidized)_)?copper_chest$/.test(name)) return 'chest';
  return null;
}

export function blockEntitySchema(state, version) {
  const kind = vanillaBlockEntityKind(state.name);
  const vanilla = vanillaSchema(kind, version);
  const legacy = schemas[blockEntityKind(state.name)];
  if (!legacy) return vanilla;
  const properties = { ...legacy.properties, ...extraBlockEntitySchema(state, version)?.properties };
  if (blockEntityKind(state.name) === 'chest') {
    properties.lootTable = { ...properties.lootTable, 'x-emptyClears': true };
    return { ...vanilla, properties };
  }
  return { ...legacy, properties };
}

export function extraBlockEntitySchema(state, version) {
  const vanilla = vanillaSchema(vanillaBlockEntityKind(state.name), version);
  const legacy = schemas[blockEntityKind(state.name)];
  if (!legacy || !vanilla) return vanilla;
  return { ...vanilla, properties: Object.fromEntries(Object.entries(vanilla.properties)
    .filter(([key]) => !Object.hasOwn(legacy.properties, key))) };
}

export function defaultJigsaw(state) {
  const vertical = /^(up|down)_/.test(state.properties?.orientation ?? '');
  const value = Object.fromEntries(Object.entries(schemas.jigsaw.properties).map(([key, field]) => [key, field.default]));
  if (vertical) value.joint = 'rollable';
  return value;
}

function id(value) {
  if (typeof value !== 'string') throw new Error('需要 Minecraft 资源 ID。');
  const name = qualified(value.trim());
  if (name.length > 256 || !resourceId.test(name)) throw new Error('无效的 Minecraft 资源 ID。');
  return name;
}

function lootSeed(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (/^[+-]?[0-9]{1,19}$/.test(text)) {
    const seed = BigInt(text);
    if (seed >= -(1n << 63n) && seed < (1n << 63n)) return seed.toString();
  }
  throw new Error('战利品表种子需要是有符号 64 位十进制整数。');
}

function schemaValue(schema, value, path = schema.title) {
  const fail = () => { throw new Error(`${path} 不符合方块实体 Schema。`); };
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
    if (!schema.properties && typeof schema.additionalProperties === 'object') return value;
    if (schema.additionalProperties === false && Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) return fail();
    if (schema.required?.some(key => value[key] === undefined)) return fail();
    return Object.fromEntries(Object.entries(schema.properties).flatMap(([key, field]) => value[key] === undefined
      ? [] : [[key, schemaValue(field, value[key], path + '.' + key)]]));
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length > schema.maxItems || value.length < schema.minItems) return fail();
    return value.map((item, index) => schemaValue(schema.items, item, `${path}[${index}]`));
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    if (!Number.isFinite(value) || schema.type === 'integer' && !Number.isInteger(value) ||
      value < schema.minimum || value > schema.maximum) return fail();
    return value;
  }
  if (schema.type === 'boolean') return typeof value === 'boolean' ? value : fail();
  if (typeof value !== 'string') return fail();
  if (schema['x-emptyClears'] && !value.trim()) return '';
  if (schema.pattern && !new RegExp(schema.pattern).test(schema.format === 'int64' ? value.trim() : value)) return fail();
  if (schema.format === 'minecraft-resource-id') value = id(value);
  else if (schema.format === 'int64') value = lootSeed(value);
  else if (!schema['x-preserveWhitespace'] && schema['x-nbt-type'] !== 'text') value = value.trim();
  if (value.length < schema.minLength || value.length > schema.maxLength || schema.enum && !schema.enum.includes(value)) return fail();
  return value;
}

function validateBlockEntity(state, value, schema) {
  if (value === undefined || value === null) return undefined;
  const kind = blockEntityKind(state.name);
  if (!schema) throw new Error('当前方块没有可用的方块实体 Schema。');
  if (kind === 'jigsaw' && typeof value === 'object' && !Array.isArray(value)) value = { ...defaultJigsaw(state), ...value };
  return schemaValue(schema, value);
}

export function blockEntityOf(state, value) {
  const kind = blockEntityKind(state.name);
  const data = validateBlockEntity(state, value, schemas[kind]);
  return kind === 'banner' && !data?.patterns.length ? undefined : data;
}

export function validateStructuredEntity(state, value, version) {
  const data = validateBlockEntity(state, value, blockEntitySchema(state, version));
  const kind = blockEntityKind(state.name);
  if (!data) return { extra: {}, clear: !kind };
  const legacy = schemas[kind];
  const extra = {};
  const fields = {};
  for (const [key, entry] of Object.entries(data)) {
    (legacy && Object.hasOwn(legacy.properties, key) ? fields : extra)[key] = entry;
  }
  const blockEntity = kind === 'chest' && !fields.lootTable || !Object.keys(fields).length
    ? undefined : blockEntityOf(state, fields);
  if (kind === 'chest' && fields.lootTableSeed !== undefined && !fields.lootTable) {
    throw new Error('填写战利品种子前需要先填写战利品表 ID。');
  }
  const keepLegacy = !Object.keys(fields).length && Object.keys(extra).length > 0;
  return { blockEntity, extra, keepLegacy };
}

export function readBlockEntity(state, tag) {
  if (!tag || typeof tag !== 'object') return undefined;
  try {
    const kind = blockEntityKind(state.name);
    if (kind === 'chest' && typeof tag.LootTable === 'string') {
      const { LootTable: lootTable, LootTableSeed: seed } = tag;
      const lootTableSeed = typeof seed === 'bigint' || Number.isSafeInteger(seed) ? String(seed) : undefined;
      return blockEntityOf(state, { lootTable, lootTableSeed });
    }
    if (kind === 'banner') {
      const patterns = Array.isArray(tag.patterns) ? tag.patterns : Array.isArray(tag.Patterns) ? tag.Patterns : [];
      const layers = [];
      for (const layer of patterns) {
        if (!layer || typeof layer !== 'object') continue;
        const pattern = layer.pattern ?? legacyPatterns[layer.Pattern];
        const color = layer.color ?? dyes[layer.Color];
        try { layers.push({ pattern: id(pattern), color: Object.hasOwn(DYE_COLORS, color) ? color : 'white' }); }
        catch { continue; }
        if (layers.length === MAX_BANNER_LAYERS) break;
      }
      return blockEntityOf(state, { patterns: layers });
    }
    if (kind === 'jigsaw') {
      const settings = defaultJigsaw(state);
      for (const key of Object.keys(settings)) {
        if (typeof tag[key] === typeof settings[key] && tag[key] !== '') settings[key] = tag[key];
      }
      return blockEntityOf(state, settings);
    }
  } catch { /* Ignore unsupported or malformed block entity data. */ }
  return undefined;
}

export function writeBlockEntity(state, value, dataVersion) {
  const kind = blockEntityKind(state.name);
  if (kind === 'jigsaw') return { id: 'minecraft:jigsaw', ...(blockEntityOf(state, value) ?? defaultJigsaw(state)) };
  if (kind !== 'banner' && kind !== 'chest') return null;
  const data = blockEntityOf(state, value);
  if (!data) return null;
  if (kind === 'chest') {
    // Before flattening, trapped chests used the ordinary chest entity type.
    const id = dataVersion < 704 ? 'Chest' : state.name === 'minecraft:trapped_chest' && dataVersion >= 1460
      ? 'minecraft:trapped_chest' : 'minecraft:chest';
    const tag = { id, LootTable: data.lootTable };
    if (data.lootTableSeed !== undefined) tag.LootTableSeed = BigInt(data.lootTableSeed);
    return tag;
  }
  if (dataVersion >= 3837) return { id: 'minecraft:banner', patterns: data.patterns };
  const Patterns = data.patterns.map(({ pattern, color }) => {
    const shortId = legacyIds.get(pattern);
    if (!shortId) throw new Error('目标 Java 版本没有旗帜图案 ' + pattern + '。');
    return { Pattern: shortId, Color: dyes.indexOf(color) };
  });
  return { id: 'minecraft:banner', Patterns };
}
