import { defaultJigsaw } from './block-entities.js';
import { emptyPool, worldgenId } from './jigsaw-resources.js';
import { boundsOf, cellKey, emptyProject, isAir, point, rotateState, stateOf } from './scene.js';

const jigsaw = 'minecraft:jigsaw';
const structureVoid = 'minecraft:structure_void';
const MAX_PIECES = 512;
const MAX_BLOCKS = 1_000_000;
const MAX_ATTEMPTS = 250_000;
const directions = ['north', 'east', 'south', 'west'];
const offsets = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
const opposite = { north: 'south', east: 'west', south: 'north', west: 'east', up: 'down', down: 'up' };
const add = (a, b) => a.map((n, axis) => n + b[axis]);
const subtract = (a, b) => a.map((n, axis) => n - b[axis]);
const rotateDirection = (name, turn) => directions.includes(name) ? directions[(directions.indexOf(name) + turn) % 4] : name;
const quarterTurns = [0, 1, 2, 3];
const yieldToUi = () => new Promise(resolve => setTimeout(resolve, 0));

export function randomJigsawSeed() {
  return crypto.getRandomValues(new BigInt64Array(1))[0].toString();
}

export async function runJigsawPreview({ reader, config, name, startTemplate, startConnector }, options) {
  const output = await generateJigsaw(reader, config, { ...options, startTemplate, startConnector });
  output.project.name = ('生成 · ' + name).slice(0, 120).replace(/[\uD800-\uDBFF]$/, '');
  return { ...output, seed: options.seed.trim() };
}

function rotate([x, y, z], turn) {
  switch (turn) {
    case 1: return [-z, y, x];
    case 2: return [-x, y, -z];
    case 3: return [z, y, -x];
    default: return [x, y, z];
  }
}

function between(a, b) {
  return { min: a.map((n, i) => Math.min(n, b[i])), max: a.map((n, i) => Math.max(n, b[i])) };
}

const inside = (bounds, volume) => bounds.min.every((n, i) => n >= volume.min[i] && bounds.max[i] <= volume.max[i]);
const intersects = (a, b) => a.min.every((n, i) => n <= b.max[i] && a.max[i] >= b.min[i]);
const contains = (bounds, pos) => pos.every((n, i) => n >= bounds.min[i] && n <= bounds.max[i]);

function randomSource(seed) {
  let state = (BigInt(seed) ^ 0x5deece66dn) & 0xffffffffffffn;
  const next = () => {
    state = (state * 0x5deece66dn + 11n) & 0xffffffffffffn;
    return Number(state >> 17n);
  };
  return bound => {
    if ((bound & (bound - 1)) === 0) return Number((BigInt(bound) * BigInt(next())) >> 31n);
    const range = 2 ** 31 - (2 ** 31 % bound);
    let bits;
    do bits = next(); while (bits >= range);
    return bits % bound;
  };
}

function shuffle(values, random) {
  const order = [...values];
  for (let i = order.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// Choose without replacement for the preview. Consecutive duplicates cannot help a rejected template fit.
function* weighted(entries, random) {
  const choices = [...entries];
  let sum = choices.reduce((total, entry) => total + entry.weight, 0);
  while (choices.length) {
    let ticket = random(sum);
    const index = choices.findIndex(entry => (ticket -= entry.weight) < 0);
    const [entry] = choices.splice(index, 1);
    sum -= entry.weight;
    yield entry.element;
  }
}

function setting(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} 需要 ${min}–${max} 的整数。`);
  return value;
}

function finalState(value) {
  const match = /^([a-z0-9_.:/-]+)(?:\[([^\]]*)\])?(?:\{[\s\S]*\})?$/.exec(value);
  if (!match) throw new Error('无效的 final_state');
  const properties = Object.fromEntries((match[2] ? match[2].split(',') : []).map(field => {
    const [key, data, extra] = field.split('=');
    if (!key || !data || extra !== undefined) throw new Error('无效的 final_state 属性');
    return [key.trim(), data.trim()];
  }));
  return stateOf({ name: match[1], properties });
}

function connector(block) {
  const [front, top] = (block.state.properties?.orientation ?? 'north_up').split('_');
  if (!Object.hasOwn(offsets, front) || !Object.hasOwn(offsets, top) || front === top || opposite[front] === top) return null;
  const data = { ...defaultJigsaw(block.state), ...block.blockEntity };
  return { pos: block.pos, front, top, ...data };
}

function makePiece(parts, turn, depth) {
  const corners = parts.flatMap(({ template }) => [[0, 0, 0], template.size.map(n => n - 1)].map(pos => rotate(pos, turn)));
  const min = [0, 1, 2].map(axis => Math.min(...corners.map(pos => pos[axis])));
  const max = [0, 1, 2].map(axis => Math.max(...corners.map(pos => pos[axis])));
  const connectors = parts.flatMap(({ connectors }) => connectors).map(port => ({
    ...port, pos: rotate(port.pos, turn), front: rotateDirection(port.front, turn), top: rotateDirection(port.top, turn),
  }));
  return { parts, turn, depth, bounds: { min, max }, connectors };
}

function orderPorts(connectors, random) {
  return shuffle(connectors, random).sort((a, b) => b.selection_priority - a.selection_priority);
}

function translate(piece, origin) {
  piece.origin = origin;
  piece.bounds = { min: add(piece.bounds.min, origin), max: add(piece.bounds.max, origin) };
  piece.connectors = piece.connectors.map(port => ({ ...port, pos: add(port.pos, origin) }));
  return piece;
}

function acceptedPort(parent, child) {
  return child.name === parent.target && child.front === opposite[parent.front] &&
    (parent.joint === 'rollable' || child.top === parent.top);
}

export async function generateJigsaw(resources, config, options = {}) {
  const { seed = '0', keepJigsaws = false, startTemplate, startConnector, progress, signal } = options;
  signal?.throwIfAborted();
  const text = String(seed).trim();
  if (!/^-?\d{1,19}$/.test(text) || BigInt.asIntN(64, BigInt(text)) !== BigInt(text)) {
    throw new Error('种子需要有符号 64 位整数。');
  }
  const size = setting(options.depth ?? config?.size ?? 6, 0, 20, '生成深度');
  const startPool = startTemplate ? null : worldgenId(config?.start_pool);
  const anchor = config?.start_jigsaw_name === undefined ? null : worldgenId(config.start_jigsaw_name);
  if (config?.type !== undefined && worldgenId(config.type) !== jigsaw) throw new Error('请选择 type 为 minecraft:jigsaw 的生成配置。');
  const startHeight = config?.start_height;
  const y = startHeight?.absolute ?? startHeight?.value?.absolute ?? 0;
  const start = point(options.origin ?? [0, y, 0], '起点');
  const distance = config?.max_distance_from_center ?? 128;
  const horizontal = setting(typeof distance === 'object' ? distance.horizontal : distance, 1, 4096, '水平生成距离');
  const vertical = setting(typeof distance === 'object' ? distance.vertical ?? horizontal : distance, 1, 4096, '垂直生成距离');
  const range = [horizontal, vertical, horizontal];
  const boundary = between(subtract(start, range), add(start, range));
  const expandInternalSpace = config?.use_expansion_hack === true;
  const random = randomSource(text);
  const warnings = new Map();
  const warn = (key, message) => { if (warnings.size < 80) warnings.set(key, message); };
  if (config?.project_start_to_heightmap || startHeight && !Number.isInteger(startHeight.absolute ?? startHeight.value?.absolute)) {
    warn('height', '高度图和非绝对高度提供器使用设置中的起点高度。');
  }
  const pools = new Map();
  const templates = new Map();
  const pieces = [];
  const queue = [];
  let lastYield = performance.now();
  let attempts = 0;
  let scheduled = 0;
  let unmatched = 0;
  let truncated = false;
  let blockCount = 0;

  async function checkpoint() {
    signal?.throwIfAborted();
    if (performance.now() - lastYield < 16) return;
    progress?.(pieces.length);
    await yieldToUi();
    signal?.throwIfAborted();
    lastYield = performance.now();
  }

  async function pool(id) {
    if (!pools.has(id)) {
      const source = await resources.pool(id);
      if (!source) warn('pool:' + id, `缺少模板池：${id}`);
      const entries = source?.elements ?? [];
      if (!Array.isArray(entries) || entries.length > 1024 || entries.some(item => !Number.isInteger(item?.weight) ||
        item.weight < 1 || item.weight > 150 || !item.element || typeof item.element !== 'object')) {
        throw new Error(`模板池 ${id} 的 elements 或 weight 无效。`);
      }
      pools.set(id, { fallback: worldgenId(source?.fallback ?? emptyPool), entries });
    }
    return pools.get(id);
  }

  async function partsFor(element) {
    const type = worldgenId(element.element_type ?? 'single_pool_element');
    if (type === 'minecraft:empty_pool_element') return [];
    if (type === 'minecraft:list_pool_element') {
      if (!Array.isArray(element.elements) || element.elements.length > 32 ||
        !element.elements.every(child => child && typeof child === 'object' && worldgenId(child.element_type ?? 'single_pool_element') !== 'minecraft:list_pool_element')) {
        throw new Error('预览支持最多 32 个子元素的一层 list_pool_element。');
      }
      const parts = [];
      for (const child of element.elements) {
        const next = await partsFor(child);
        if (next === null) return null;
        parts.push(...next);
      }
      return parts;
    }
    if (!['minecraft:single_pool_element', 'minecraft:legacy_single_pool_element'].includes(type) || typeof element.location !== 'string') {
      warn('element:' + type, `预览已跳过模板池元素：${type}`);
      return null;
    }
    const id = worldgenId(element.location);
    if (element.projection === 'terrain_matching') warn('projection', 'terrain_matching 模板按平坦空间拼接。');
    if (element.processors && element.processors !== 'minecraft:empty' && element.processors !== 'empty' &&
      (!Array.isArray(element.processors) || element.processors.length)) {
      warn('processors', '预览跳过模板处理器。');
    }
    if (!templates.has(id)) {
      const template = await resources.template(id);
      if (!template) {
        warn('template:' + id, `缺少 NBT 模板：${id}`);
        templates.set(id, null);
      } else {
        point(template.size, '模板尺寸');
        if (template.size.some(n => n < 1) || template.blocks.length > MAX_BLOCKS) throw new Error(`模板尺寸或方块数不受支持：${id}`);
        const connectors = template.blocks.filter(block => block.state.name === jigsaw).map(connector).filter(Boolean);
        templates.set(id, { template, connectors });
      }
    }
    const parsed = templates.get(id);
    return parsed ? [{ id, ...parsed, legacy: type === 'minecraft:legacy_single_pool_element' }] : null;
  }

  async function chooseStart() {
    const elements = startTemplate ? [{ element_type: 'single_pool_element', location: startTemplate }]
      : weighted((await pool(startPool)).entries, random);
    for (const element of elements) {
      await checkpoint();
      const parts = await partsFor(element);
      if (parts === null) continue;
      if (!parts.length) break;
      const piece = makePiece(parts, startTemplate ? 0 : random(4), 0);
      const port = anchor && shuffle(piece.connectors, random).find(connector => connector.name === anchor);
      if (anchor && !port) {
        warn('anchor', `起始模板缺少拼图名称：${anchor}`);
        continue;
      }
      if (port) return translate(piece, subtract(start, port.pos));
      if (startTemplate) return translate(piece, start);
      const center = piece.bounds.min.map((min, axis) => axis === 1 ? min : Math.floor((min + piece.bounds.max[axis]) / 2));
      return translate(piece, subtract(start, center));
    }
    throw new Error(`无法选择起始模板。${[...warnings.values()].join(' ')}`);
  }

  function install(piece, attached, space, only, priority = 0) {
    const count = piece.parts.reduce((total, part) => total + part.template.blocks.length, 0);
    if (pieces.length === MAX_PIECES || blockCount + count > MAX_BLOCKS) { truncated = true; return; }
    blockCount += count;
    pieces.push(piece);
    piece.space = space;
    const { min, max } = piece.bounds;
    // Street templates reserve room above internal ports for attached buildings.
    const ceiling = expandInternalSpace && max[1] - min[1] < 16 ? boundary.max[1] : max[1];
    piece.innerSpace = { bounds: { min, max: [max[0], ceiling, max[2]] }, pieces: [], owner: piece };
    space.pieces.push(piece);
    if (piece.depth > size || piece.depth === 0 && size === 0) return;
    const ports = orderPorts(piece.connectors, random);
    for (const port of ports) {
      if (attached && cellKey(port.pos) === cellKey(attached.pos) && port.name === attached.name) continue;
      if (only && cellKey(only) !== cellKey(port.pos)) continue;
      if (port.pool && port.pool !== emptyPool) queue.push({ piece, port, priority, order: scheduled++ });
    }
  }

  const first = await chooseStart();
  const selected = startConnector && add(point(startConnector, '拼图方块坐标'), first.origin);
  if (selected && !first.connectors.some(port => cellKey(port.pos) === cellKey(selected))) {
    throw new Error('选中的方块没有可用的拼图片连接。');
  }
  const world = { bounds: boundary, pieces: [], owner: null };
  install(first, null, world, selected);
  let cursor = 0;
  while (cursor < queue.length && !truncated) {
    await checkpoint();
    // A placement priority applies to the child's pending connectors.
    const { piece, port } = queue[cursor++];
    const position = add(port.pos, offsets[port.front]);
    const space = contains(piece.bounds, position) ? piece.innerSpace : piece.space;
    const ancestors = new Set();
    for (let ancestor = space.owner; ancestor; ancestor = ancestor.space.owner) ancestors.add(ancestor);
    const main = await pool(worldgenId(port.pool));
    const entries = [piece.depth < size ? main.entries : [], (await pool(main.fallback)).entries];
    let placed = false;
    for (const group of entries) {
      for (const element of weighted(group, random)) {
        await checkpoint();
        const parts = await partsFor(element);
        if (parts === null) continue;
        if (!parts.length) { placed = true; break; }
        for (const turn of shuffle(quarterTurns, random)) {
          const candidate = makePiece(parts, turn, piece.depth + 1);
          for (const incoming of orderPorts(candidate.connectors, random)) {
            if (++attempts > MAX_ATTEMPTS) { truncated = true; break; }
            if (!acceptedPort(port, incoming)) continue;
            const translation = subtract(position, incoming.pos);
            const bounds = { min: add(candidate.bounds.min, translation), max: add(candidate.bounds.max, translation) };
            if (!inside(bounds, space.bounds) || (expandInternalSpace ? pieces : space.pieces)
              .some(other => !ancestors.has(other) && intersects(bounds, other.bounds))) continue;
            const child = translate(candidate, translation);
            const newStart = queue.length;
            install(child, { ...incoming, pos: position }, space, undefined, port.placement_priority);
            if (queue.length > newStart) {
              const waiting = queue.splice(cursor);
              waiting.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.order - b.order);
              queue.push(...waiting);
            }
            placed = true;
            break;
          }
          if (placed || truncated) break;
        }
        if (placed || truncated) break;
      }
      if (placed || truncated) break;
    }
    if (!placed && !truncated && (piece.depth < size || entries[1].length)) unmatched++;
  }
  if (truncated) warn('limit', '已达到预览的模板数、方块数或匹配次数上限，结果只包含已完成部分。');
  if (unmatched) warn('unmatched', `${unmatched} 个拼图连接未找到可放置的模板。`);
  const blocks = new Map();
  let written = 0;
  for (const piece of pieces) {
    await checkpoint();
    for (const { template, legacy } of piece.parts) {
      for (const block of template.blocks) {
        if (++written % 2048 === 0) await checkpoint();
        const pos = point(add(rotate(block.pos, piece.turn), piece.origin));
        let name = block.state.name;
        let output = block;
        if (name === structureVoid || legacy && isAir(name)) continue;
        if (name === jigsaw && !keepJigsaws) {
          const value = block.blockEntity?.final_state ?? 'minecraft:air';
          if (value.includes('{')) warn('final-nbt', '拼图 final_state 中的内联 NBT 未写入预览。');
          try { output = { state: finalState(value) }; }
          catch {
            warn('final-state', '无法解析的拼图 final_state 已按空气处理。');
            output = { state: stateOf('air') };
          }
          name = output.state.name;
        }
        const key = cellKey(pos);
        if (name === structureVoid) continue;
        if (isAir(name)) blocks.delete(key);
        else blocks.set(key, { ...output, pos, state: rotateState(output.state, piece.turn) });
      }
    }
  }
  const project = emptyProject(first.parts[0]?.template.dataVersion);
  project.blocks = [...blocks.values()];
  return { project, pieces: pieces.map(piece => ({ templates: piece.parts.map(part => part.id), depth: piece.depth,
    origin: piece.origin, rotation: piece.turn * 90, bounds: piece.bounds })), bounds: boundsOf(project.blocks), warnings: [...warnings.values()] };
}
