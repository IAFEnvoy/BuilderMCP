import { blockEntityOf } from './block-entities.js';
import { DEFAULT_DATA_VERSION, MAX_COORDINATE, point, stateOf } from './scene.js';

export const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
export const MAX_TEMPLATE_BYTES = 32 * 1024 * 1024;
const resourcePath = /(?:^|\/)data\/([a-z0-9_.-]+)\/(worldgen\/structure|worldgen\/template_pool|structures?)\/([a-z0-9_./-]+)\.(json|nbt)$/;
export const emptyPool = 'minecraft:empty';

export function worldgenId(value) {
  if (typeof value !== 'string') throw new Error('缺少结构资源 ID。');
  const id = stateOf(value).name;
  if (id.split(':')[1].split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error(`无效的结构资源 ID：${id}`);
  }
  return id;
}

async function readJson(file) {
  if (file.size > MAX_CONFIG_BYTES) throw new Error(`JSON 文件超过 4 MiB：${file.name}`);
  try {
    const value = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (error) {
    throw new Error(`${file.name} 的 JSON 无效：${error.message}`);
  }
  throw new Error(`${file.name} 需要一个 JSON 对象。`);
}

export function indexJigsawDirectory(files) {
  const index = { structure: new Map(), pool: new Map(), template: new Map() };
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const match = resourcePath.exec(path);
    if (!match) continue;
    const [, namespace, folder, relative, extension] = match;
    const kind = folder === 'worldgen/structure' ? 'structure' : folder === 'worldgen/template_pool' ? 'pool' : 'template';
    if (extension !== (kind === 'template' ? 'nbt' : 'json')) continue;
    const id = worldgenId(`${namespace}:${relative}`);
    const previous = index[kind].get(id);
    if (previous) {
      if (kind !== 'template' || previous.folder === folder) throw new Error(`目录含有重复的资源：${id}`);
      if (folder === 'structures') continue;
    }
    index[kind].set(id, { file, folder });
  }
  if (!Object.values(index).some(files => files.size)) {
    throw new Error('目录内没有找到 data/<命名空间> 下的结构、模板池或 NBT 模板。');
  }
  return index;
}

function inlineResources(entries, label) {
  if (entries === undefined) return new Map();
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error(`${label} 需要一个资源 ID 到数据的映射。`);
  return new Map(Object.entries(entries).map(([id, value]) => [worldgenId(id), value]));
}

function inlineTemplate(template, id) {
  const { size, blocks, dataVersion = DEFAULT_DATA_VERSION } = template ?? {};
  point(size, `模板 ${id} 的尺寸`);
  if (size.some(n => n < 1) || !Array.isArray(blocks) || blocks.length > 1_000_000 ||
    !Number.isInteger(dataVersion) || dataVersion < 1 || dataVersion > 2_147_483_647) {
    throw new Error(`模板 ${id} 需要有效的 size、blocks 和 DataVersion。`);
  }
  return { size, dataVersion, blocks: blocks.map(block => {
    const pos = point(block?.pos);
    if (pos.some((value, axis) => value < 0 || value >= size[axis])) throw new Error(`模板 ${id} 的方块坐标超出尺寸。`);
    const state = stateOf(block.state);
    const blockEntity = blockEntityOf(state, block.blockEntity);
    return { pos, state, ...(blockEntity && { blockEntity }) };
  }) };
}

export async function readJigsawConfig(file) {
  return parseJigsawConfig(await readJson(file));
}

export function parseJigsawConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('生成配置需要一个 JSON 对象。');
  const generation = config.generation ?? config;
  if (!generation || typeof generation !== 'object' || Array.isArray(generation) || typeof generation.start_pool !== 'string') {
    throw new Error('生成配置需要 start_pool，可使用原版 worldgen/structure JSON 或带 generation、pools、templates 的配置。');
  }
  return {
    generation, pools: inlineResources(config.pools, 'pools'), templates: inlineResources(config.templates, 'templates'),
  };
}

export function projectJigsawSource(reader, template) {
  const startTemplate = 'builder:current_project';
  return {
    reader: { ...reader, template: id => id === startTemplate ? template : reader.template(id) },
    startTemplate, startConnector: template.selected, name: template.name,
  };
}

export function jigsawResourceReader(directory, custom) {
  return {
    async generation(id) {
      const source = directory?.structure.get(id);
      if (!source) throw new Error(`找不到结构生成配置：${id}`);
      return readJson(source.file);
    },
    async pool(id) {
      if (custom?.pools.has(id)) return custom.pools.get(id);
      if (id === emptyPool) return { fallback: emptyPool, elements: [] };
      const source = directory?.pool.get(id);
      return source ? readJson(source.file) : null;
    },
    async template(id) {
      if (custom?.templates.has(id)) return inlineTemplate(custom.templates.get(id), id);
      const source = directory?.template.get(id);
      if (!source) return null;
      const { file } = source;
      if (file.size > MAX_TEMPLATE_BYTES) throw new Error(`模板超过 32 MiB：${id}`);
      const { decodeJavaTemplate } = await import('./structure.js');
      const template = await decodeJavaTemplate(new Uint8Array(await file.arrayBuffer()));
      if (template.size.some(n => n > MAX_COORDINATE)) throw new Error(`模板尺寸超过坐标范围：${id}`);
      return template;
    },
  };
}
