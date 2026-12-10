import { gzipSync } from 'fflate';
import { readNbt, TAG } from './nbt.js';
import { effectiveNbt, importedNbt } from './raw-nbt.js';
import { boundsOf, cellKey, emptyProject, isAir, JAVA_STRUCTURE_FORMATS, point, stateKey, stateOf } from './scene.js';

const MAX_LITEMATIC_VOLUME = 16_000_000;

class NbtWriter {
  buffer = new ArrayBuffer(4096);
  view = new DataView(this.buffer);
  offset = 0;

  reserve(size) {
    const offset = this.offset;
    this.offset += size;
    if (this.offset > this.buffer.byteLength) {
      const buffer = new ArrayBuffer(Math.max(this.offset, this.buffer.byteLength * 2));
      new Uint8Array(buffer).set(new Uint8Array(this.buffer));
      this.buffer = buffer;
      this.view = new DataView(buffer);
    }
    return offset;
  }

  byte(value) { const offset = this.reserve(1); this.view.setUint8(offset, value); }
  short(value) { const offset = this.reserve(2); this.view.setUint16(offset, value); }
  int(value) { const offset = this.reserve(4); this.view.setInt32(offset, value); }
  long(value) { const offset = this.reserve(8); this.view.setBigInt64(offset, BigInt(value)); }
  float(value) { const offset = this.reserve(4); this.view.setFloat32(offset, Number(value)); }
  double(value) { const offset = this.reserve(8); this.view.setFloat64(offset, Number(value)); }

  string(value) {
    const bytes = [];
    // Java NBT uses modified UTF-8, including separate encodings for UTF-16 surrogates.
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      if (c > 0 && c < 128) bytes.push(c);
      else if (c < 2048) bytes.push(192 | c >> 6, 128 | c & 63);
      else bytes.push(224 | c >> 12, 128 | c >> 6 & 63, 128 | c & 63);
    }
    if (bytes.length > 65535) throw new Error('NBT 字符串过长。');
    this.short(bytes.length);
    const offset = this.reserve(bytes.length);
    new Uint8Array(this.buffer, offset, bytes.length).set(bytes);
  }

  tag(type, name, value) {
    this.byte(TAG[type]);
    this.string(name);
    this[type](value);
  }

  compound(write) {
    write(this);
    this.byte(TAG.end);
  }

  list({ type, items }) {
    this.byte(TAG[type]);
    this.int(items.length);
    for (const item of items) this[type](item);
  }

  longs(words) {
    this.int(words.length / 2);
    for (let i = 0; i < words.length; i += 2) {
      this.int(words[i + 1]);
      this.int(words[i]);
    }
  }

  finish() { return gzipSync(new Uint8Array(this.buffer, 0, this.offset)); }
}

function paletteEntry(state, usesModernKeys) {
  return nbt => {
    nbt.tag('string', usesModernKeys ? 'id' : 'Name', state.name);
    if (state.properties) {
      nbt.tag('compound', usesModernKeys ? 'properties' : 'Properties', properties => {
        for (const [key, value] of Object.entries(state.properties)) properties.tag('string', key, value);
      });
    }
  };
}

function writeVec(nbt, name, vector) {
  nbt.tag('compound', name, child => {
    for (const [i, axis] of ['x', 'y', 'z'].entries()) child.tag('int', axis, vector[i]);
  });
}

function writeEmptyLists(nbt, names) {
  for (const name of names) nbt.tag('list', name, { type: 'compound', items: [] });
}

const nbtType = type => ({ byte_array: 'bytes', int_array: 'ints', long_array: 'longs' })[type] ?? type;

function writeRawValue(nbt, { type, value }) {
  if (type === 'compound') return nbt.compound(child => writeEntity(child, value));
  if (type === 'list') {
    nbt.byte(TAG[nbtType(value[0]?.type ?? 'end')]);
    nbt.int(value.length);
    for (const item of value) writeRawValue(nbt, item);
  } else if (type.endsWith('_array')) {
    nbt.int(value.length);
    for (const item of value) nbt[type.split('_')[0]](item);
  } else nbt[type](value);
}

function writeEntity(nbt, entity) {
  for (const [key, tag] of Object.entries(entity)) {
    nbt.byte(TAG[nbtType(tag.type)]);
    nbt.string(key);
    writeRawValue(nbt, tag);
  }
}

function litematicVersionFor(dataVersion) {
  // Match Nucleation's format versions for the desktop writer.
  if (dataVersion >= 3837) return 7;
  if (dataVersion >= 2860) return 6;
  return dataVersion >= 1631 ? 5 : 4;
}

export function encodeStructure(project, format, { preserveOrigin = false, softwareVersion } = {}) {
  if (!JAVA_STRUCTURE_FORMATS.includes(format)) throw new Error('未知结构格式。');
  const bounds = boundsOf(project.blocks) ?? { min: [0, 0, 0], max: [0, 0, 0] };
  const litematic = format === 'litematic';
  // Java structure positions are nonnegative. Litematica can store the region origin separately.
  const offset = preserveOrigin && !litematic ? bounds.min.map(n => Math.min(n, 0)) : bounds.min;
  const size = bounds.max.map((n, axis) => n - offset[axis] + 1);
  const [width, height, depth] = size;
  const volume = width * height * depth;
  const { dataVersion } = project;
  if (litematic && volume > MAX_LITEMATIC_VOLUME) throw new Error('投影的包围盒超过 1600 万格。');

  const palette = litematic ? [{ name: 'minecraft:air' }] : [];
  const indices = new Map(palette.map((state, i) => [stateKey(state), i]));
  const blocks = [...project.blocks].sort((a, b) => a.pos[1] - b.pos[1] || a.pos[2] - b.pos[2] || a.pos[0] - b.pos[0]);
  const relative = blocks.map(block => {
    const { pos, state } = block;
    if (block.rawNbt && block.rawNbt.edition !== 'java') {
      throw new Error('该结构包含基岩版 Raw NBT，请选择 .mcstructure 格式。');
    }
    const key = stateKey(state);
    if (!indices.has(key)) {
      indices.set(key, palette.length);
      palette.push(state);
    }
    return { pos: pos.map((n, i) => n - offset[i]), index: indices.get(key), entity: effectiveNbt(block, dataVersion, 'java') };
  });
  // Java 26.3 renamed the block state keys starting at DataVersion 5006.
  const paletteEntries = palette.map(state => paletteEntry(state, dataVersion >= 5006));
  const namespaces = new Set();
  for (const state of palette) {
    const name = state.name.includes(':') ? state.name : `minecraft:${state.name}`;
    if (!isAir(name)) namespaces.add(name.split(':', 1)[0]);
  }

  const writer = new NbtWriter();
  writer.tag('compound', '', nbt => {
    nbt.tag('compound', 'BuilderMCP', metadata => {
      if (softwareVersion !== undefined) metadata.tag('string', 'SoftwareVersion', softwareVersion);
      metadata.tag('list', 'BlockNamespaces', { type: 'string', items: [...namespaces].sort() });
    });
    if (!litematic) {
      nbt.tag('int', 'DataVersion', dataVersion);
      nbt.tag('list', 'size', { type: 'int', items: size });
      nbt.tag('list', 'palette', { type: 'compound', items: paletteEntries });
      nbt.tag('list', 'blocks', {
        type: 'compound', items: relative.map(({ pos, index, entity }) => block => {
          block.tag('list', 'pos', { type: 'int', items: pos });
          block.tag('int', 'state', index);
          if (entity) block.tag('compound', 'nbt', tag => writeEntity(tag, entity));
        }),
      });
      writeEmptyLists(nbt, ['entities']);
      return;
    }

    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    const words = new Uint32Array(Math.ceil(volume * bits / 64) * 2);
    for (const { pos: [x, y, z], index } of relative) {
      const bit = ((y * depth + z) * width + x) * bits;
      const word = Math.floor(bit / 32);
      const shift = bit % 32;
      words[word] |= index << shift;
      if (shift + bits > 32) words[word + 1] |= index >>> (32 - shift);
    }
    const version = litematicVersionFor(dataVersion);
    nbt.tag('int', 'Version', version);
    if (dataVersion >= 3120) nbt.tag('int', 'SubVersion', 1);
    nbt.tag('int', 'MinecraftDataVersion', dataVersion);
    nbt.tag('compound', 'Metadata', meta => {
      const now = Date.now();
      meta.tag('string', 'Name', project.name);
      meta.tag('string', 'Author', 'Builder MCP');
      meta.tag('string', 'Description', '');
      meta.tag('long', 'TimeCreated', now);
      meta.tag('long', 'TimeModified', now);
      meta.tag('int', 'RegionCount', 1);
      const countTag = version === 4 ? 'long' : 'int';
      meta.tag(countTag, 'TotalBlocks', blocks.length);
      meta.tag(countTag, 'TotalVolume', volume);
      writeVec(meta, 'EnclosingSize', size);
    });
    nbt.tag('compound', 'Regions', regions => {
      regions.tag('compound', 'Main', region => {
        writeVec(region, 'Position', preserveOrigin ? bounds.min : [0, 0, 0]);
        writeVec(region, 'Size', size);
        region.tag('list', 'BlockStatePalette', { type: 'compound', items: paletteEntries });
        region.tag('longs', 'BlockStates', words);
        const tiles = relative.filter(block => block.entity).map(({ pos, entity }) => tag => {
          writeEntity(tag, entity);
          for (const [i, axis] of ['x', 'y', 'z'].entries()) tag.tag('int', axis, pos[i]);
        });
        region.tag('list', 'TileEntities', { type: 'compound', items: tiles });
        writeEmptyLists(region, ['Entities', 'PendingBlockTicks']);
        if (version >= 5) writeEmptyLists(region, ['PendingFluidTicks']);
      });
    });
  });
  return writer.finish();
}

const isCompound = value => value != null && Object.getPrototypeOf(value) === null;
const isVector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isInteger);

function readPalette(list) {
  if (!Array.isArray(list)) throw new Error('结构文件缺少有效的方块调色板。');
  return list.map(entry => {
    const name = entry?.Name ?? entry?.id;
    const properties = entry?.Name === undefined ? entry?.properties : entry.Properties;
    if (!isCompound(entry) || (properties !== undefined && !isCompound(properties))) {
      throw new Error('方块调色板包含无效的状态。');
    }
    return stateOf({ name, properties });
  });
}

function addBlock(blocks, pos, state, tag, dataVersion, litematic = false) {
  point(pos, '导入方块的坐标');
  blocks.set(cellKey(pos), { pos, state, ...importedNbt(state, tag, dataVersion, litematic) });
}

function readJavaBlocks(root, blocks, dataVersion, includeAir = false) {
  const { size, blocks: entries } = root;
  if (!isVector(size) || size.some(n => n < 0) || !Array.isArray(entries)) {
    throw new Error('文件不是有效的 Minecraft Java 版原版结构。');
  }
  const palette = readPalette(root.palette ?? root.palettes?.[0]);
  for (const entry of entries) {
    const pos = entry?.pos;
    const index = entry?.state;
    if (!isVector(pos) || pos.some((n, axis) => n < 0 || n >= size[axis])) {
      throw new Error('结构中有方块的坐标超出文件声明的尺寸。');
    }
    if (!Number.isInteger(index) || !palette[index]) throw new Error('结构引用了无效的方块索引。');
    const state = palette[index];
    if (includeAir || !isAir(state.name)) addBlock(blocks, pos, state, isCompound(entry.nbt) ? entry.nbt : undefined, dataVersion);
  }
}

export async function decodeJavaTemplate(bytes) {
  const root = await readNbt(bytes, { blockEntities: 'nbt' });
  const dataVersion = emptyProject(Number.isInteger(root.DataVersion) && root.DataVersion > 0 ? root.DataVersion : undefined).dataVersion;
  const blocks = new Map();
  readJavaBlocks(root, blocks, dataVersion, true);
  return { size: root.size, dataVersion, blocks: [...blocks.values()] };
}

function regionVector(value) {
  const result = [value?.x, value?.y, value?.z];
  if (!isVector(result)) throw new Error('Litematica 区域的坐标或尺寸无效。');
  return result;
}

function tilePosition(tag) {
  if (tag.Pos?.type === 'int_array') return tag.Pos.value;
  return [tag.x?.value, tag.y?.value, tag.z?.value];
}

function packedIndex(words, bit, bits, mask) {
  const word = Math.floor(bit / 32);
  const shift = bit % 32;
  // Each NBT long stores its high 32 bits first, while packing starts in the low bits.
  const low = words.getUint32((word ^ 1) * 4) >>> shift;
  if (shift + bits <= 32) return low & mask;
  const high = words.getUint32(((word + 1) ^ 1) * 4) << (32 - shift);
  return (low | high) & mask;
}

function readLitematicBlocks(root, blocks, dataVersion) {
  if (!isCompound(root.Regions)) throw new Error('文件缺少 Litematica 区域。');
  let totalVolume = 0;
  for (const name of Object.keys(root.Regions).sort()) {
    const region = root.Regions[name];
    const position = regionVector(region?.Position);
    const size = regionVector(region?.Size);
    const min = position.map((n, axis) => size[axis] < 0 ? n + size[axis] + 1 : n);
    const [width, height, depth] = size.map(Math.abs);
    const layerSize = width * depth;
    const volume = layerSize * height;
    totalVolume += volume;
    if (!volume) throw new Error('Litematica 区域的尺寸不能为 0。');
    if (totalVolume > MAX_LITEMATIC_VOLUME) throw new Error('投影的区域总体积超过 1600 万格。');

    const palette = readPalette(region.BlockStatePalette);
    if (!palette.length) throw new Error('Litematica 区域的方块调色板为空。');
    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    const mask = (1 << bits) - 1;
    const words = region.BlockStates;
    if (!(words instanceof DataView) || words.byteLength !== Math.ceil(volume * bits / 64) * 8) {
      throw new Error('Litematica 区域的方块数据长度与调色板或尺寸不匹配。');
    }
    const tiles = new Map();
    for (const entity of Array.isArray(region.TileEntities) ? region.TileEntities : []) {
      if (entity.type !== 'compound') continue;
      const tag = entity.value;
      const pos = tilePosition(tag);
      if (isVector(pos)) tiles.set(cellKey(pos), tag);
    }
    for (let i = 0; i < volume; i++) {
      const state = palette[packedIndex(words, i * bits, bits, mask)];
      if (!state) throw new Error('投影引用了无效的方块索引。');
      if (isAir(state.name)) continue;
      const local = [i % width, Math.floor(i / layerSize), Math.floor(i / width) % depth];
      const pos = local.map((n, axis) => n + min[axis]);
      addBlock(blocks, pos, state, tiles.get(cellKey(local)), dataVersion, true);
    }
  }
}

export async function decodeStructure(bytes, format, filename) {
  if (!JAVA_STRUCTURE_FORMATS.includes(format)) throw new Error('未知结构格式。');
  const root = await readNbt(bytes, { blockEntities: format });
  const litematic = format === 'litematic';
  const dataVersion = litematic ? root.MinecraftDataVersion : root.DataVersion;
  if (dataVersion !== undefined && (!Number.isInteger(dataVersion) || dataVersion > 2_147_483_647)) {
    throw new Error('结构文件中的 DataVersion 无效。');
  }
  const project = emptyProject(dataVersion > 0 ? dataVersion : undefined);
  const blocks = new Map();
  if (litematic) readLitematicBlocks(root, blocks, project.dataVersion);
  else readJavaBlocks(root, blocks, project.dataVersion);

  const label = litematic && typeof root.Metadata?.Name === 'string' ? root.Metadata.Name.trim() : '';
  project.name = (label || filename?.trim() || project.name).slice(0, 120).replace(/[\uD800-\uDBFF]$/, '').trim() || project.name;
  project.blocks = [...blocks.values()];
  return project;
}
