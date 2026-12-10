import { isAbsolute } from '@tauri-apps/api/path';
import { desktop, jigsawConfigFile, listJigsawFiles } from './desktop.js';
import { runJigsawPreview } from './jigsaw-generation.js';
import { indexJigsawDirectory, jigsawResourceReader, parseJigsawConfig, projectJigsawSource, readJigsawConfig, worldgenId } from './jigsaw-resources.js';
import { point } from './scene.js';

export async function runMcpJigsaw({
  datapack_path, config_path, config, structure_id, start_pool, start_template, from_project = false,
  start_connector, seed = '0', depth, origin, keep_jigsaws = false,
}, { currentTemplate, signal, progress }) {
  if (typeof from_project !== 'boolean' || typeof keep_jigsaws !== 'boolean') throw new Error('from_project and keep_jigsaws must be booleans.');
  const sources = [config_path, config, structure_id, start_pool, start_template, from_project ? true : undefined];
  const choices = sources.filter(value => value !== undefined).length;
  if (choices > 1) throw new Error('Choose one of config_path, config, structure_id, start_pool, start_template, or from_project.');
  if (!choices && datapack_path === undefined) throw new Error('Provide a data pack directory or a starting source.');
  if (start_connector !== undefined && !from_project) throw new Error('start_connector requires from_project.');
  if (start_connector !== undefined) point(start_connector, 'Start connector');
  if (origin !== undefined) point(origin, 'Origin');
  if (depth !== undefined && (!Number.isInteger(depth) || depth < 0 || depth > 20)) throw new Error('depth must be an integer from 0 to 20.');
  if (typeof seed !== 'string' || !/^-?\d{1,19}$/.test(seed.trim()) ||
    BigInt.asIntN(64, BigInt(seed)) !== BigInt(seed)) throw new Error('seed must be a signed 64-bit decimal string.');

  for (const path of [datapack_path, config_path]) {
    if (path !== undefined && (typeof path !== 'string' || !path.trim() || path.includes('\0') || desktop && !await isAbsolute(path))) {
      throw new Error('Provide an absolute path on the machine running Builder MCP.');
    }
  }
  if (config_path !== undefined && !/\.json$/i.test(config_path)) throw new Error('config_path must point to a JSON file.');
  signal?.throwIfAborted();
  const directory = datapack_path === undefined ? null : indexJigsawDirectory(await listJigsawFiles(datapack_path));
  let custom;
  if (config_path !== undefined) custom = await readJigsawConfig(jigsawConfigFile(config_path));
  else if (config !== undefined) custom = parseJigsawConfig(config);
  let reader = jigsawResourceReader(directory, custom);
  let generation = custom?.generation;
  let startTemplate;
  let startConnector;
  let name;
  if (from_project) {
    const template = currentTemplate(start_connector);
    if (!template) throw new Error('Choose a Java project that contains at least one jigsaw block.');
    ({ reader, startTemplate, startConnector, name } = projectJigsawSource(reader, template));
  } else if (start_template !== undefined) {
    name = startTemplate = worldgenId(start_template);
  } else if (start_pool !== undefined) {
    name = worldgenId(start_pool);
    generation = { start_pool: name };
  } else if (generation) {
    name = worldgenId(generation.start_pool);
  } else if (structure_id !== undefined) {
    name = worldgenId(structure_id);
    generation = await reader.generation(name);
  } else {
    for (const [kind, files] of [['structure_id', directory.structure], ['start_pool', directory.pool], ['start_template', directory.template]]) {
      if (!files.size) continue;
      const ids = [...files.keys()].sort();
      if (ids.length !== 1) {
        throw new Error(`Choose ${kind} from the data pack: ${ids.slice(0, 25).join(', ')}${ids.length > 25 ? ` (and ${ids.length - 25} more)` : ''}.`);
      }
      [name] = ids;
      if (kind === 'structure_id') generation = await reader.generation(name);
      else if (kind === 'start_pool') generation = { start_pool: name };
      else startTemplate = name;
      break;
    }
  }
  const input = { reader, config: generation, name, startTemplate, startConnector };
  const options = { depth, origin, keepJigsaws: keep_jigsaws };
  const reroll = (seed, signal) => runJigsawPreview(input, { ...options, seed, signal });
  const output = await runJigsawPreview(input, { ...options, seed, signal, progress });
  return { ...output, reroll };
}
