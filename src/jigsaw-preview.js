import { runJigsawPreview } from './jigsaw-generation.js';
import { indexJigsawDirectory, jigsawResourceReader, projectJigsawSource, readJigsawConfig } from './jigsaw-resources.js';

export function bindJigsawTest({ currentTemplate, showResult }) {
  const byId = id => document.getElementById(id);
  const dialog = byId('jigsaw-test-dialog');
  const folder = byId('jigsaw-test-directory');
  const configFile = byId('jigsaw-test-config');
  const chooseFolder = byId('jigsaw-test-choose-directory');
  const chooseConfig = byId('jigsaw-test-choose-config');
  const select = byId('jigsaw-test-source');
  const form = byId('jigsaw-test-form');
  const depth = byId('jigsaw-test-depth');
  const y = byId('jigsaw-test-y');
  const summary = byId('jigsaw-test-status');
  const run = byId('jigsaw-test-run');
  let directory;
  let custom;
  let active;
  let loading = false;
  let sourceRequest = 0;
  let generation = 0;

  function updateSources() {
    const selected = select.value;
    const choices = [];
    if (custom) choices.push(new Option('配置 · ' + custom.name, 'config'));
    if (active) choices.push(new Option('当前项目 · ' + active.name, 'project'));
    for (const id of [...directory?.structure.keys() ?? []].sort()) choices.push(new Option(id, 'structure:' + id));
    if (!directory?.structure.size) {
      for (const id of [...directory?.pool.keys() ?? []].sort()) choices.push(new Option('模板池 · ' + id, 'pool:' + id));
    }
    for (const id of [...directory?.template.keys() ?? []].sort()) choices.push(new Option('模板 · ' + id, 'template:' + id));
    select.replaceChildren(...(choices.length ? choices : [new Option('请先导入数据包或生成配置', '')]));
    if (choices.some(option => option.value === selected)) select.value = selected;
    run.disabled = loading || !choices.length;
    select.disabled = loading || !choices.length;
    chooseFolder.disabled = chooseConfig.disabled = loading;
    byId('jigsaw-test-directory-label').textContent = directory
      ? `${directory.name} · ${directory.structure.size} 个配置 · ${directory.pool.size} 个池 · ${directory.template.size} 个模板`
      : '未导入数据包';
    byId('jigsaw-test-config-label').textContent = custom?.name ?? '未导入配置';
  }

  async function source() {
    const reader = jigsawResourceReader(directory, custom);
    const value = select.value;
    const split = value.indexOf(':');
    const kind = split < 0 ? value : value.slice(0, split);
    const id = value.slice(split + 1);
    if (kind === 'config') return { reader, config: custom.generation, name: custom.name.replace(/\.json$/i, '') };
    if (kind === 'structure') return { reader, config: await reader.generation(id), name: id };
    if (kind === 'pool') return { reader, config: { start_pool: id }, name: id };
    if (kind === 'template') return { reader, startTemplate: id, name: id };
    if (kind === 'project') return projectJigsawSource(reader, active);
    throw new Error('请选择起始结构。');
  }

  function report(text, error = false) {
    summary.textContent = text;
    summary.classList.toggle('error', error);
  }

  async function defaults() {
    const request = ++sourceRequest;
    depth.value = '6';
    y.value = '0';
    if (!select.value) return;
    try {
      const { config } = await source();
      if (request !== sourceRequest) return;
      if (Number.isInteger(config?.size)) depth.value = config.size;
      const height = config?.start_height?.absolute ?? config?.start_height?.value?.absolute;
      if (Number.isInteger(height)) y.value = height;
      report('');
    } catch (error) {
      if (request === sourceRequest) report(error.message, true);
    }
  }

  chooseFolder.addEventListener('click', () => folder.click());
  chooseConfig.addEventListener('click', () => configFile.click());
  folder.addEventListener('change', () => {
    if (!folder.files.length) return;
    try {
      directory = { ...indexJigsawDirectory(folder.files), name: folder.files[0].webkitRelativePath.split('/')[0] };
      updateSources();
      if (!custom) select.value = select.querySelector('option[value^="structure:"], option[value^="pool:"], option[value^="template:"]')?.value ?? select.value;
      void defaults();
    } catch (error) { report(error.message, true); }
    finally { folder.value = ''; }
  });

  configFile.addEventListener('change', async () => {
    const [file] = configFile.files;
    configFile.value = '';
    if (!file) return;
    loading = true;
    updateSources();
    try {
      custom = { ...await readJigsawConfig(file), name: file.name };
      updateSources();
      select.value = 'config';
      await defaults();
    } catch (error) { report(error.message, true); }
    finally {
      loading = false;
      updateSources();
    }
  });

  select.addEventListener('change', () => { void defaults(); });
  dialog.addEventListener('close', () => { generation++; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (loading) return;
    loading = true;
    const request = ++generation;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    dialog.addEventListener('close', cancel, { once: true });
    folder.disabled = configFile.disabled = true;
    updateSources();
    report('正在读取模板和生成结构…');
    try {
      const input = await source();
      const seed = byId('jigsaw-test-seed').value.trim();
      const options = { depth: depth.valueAsNumber, origin: [0, y.valueAsNumber, 0], keepJigsaws: byId('jigsaw-test-keep').checked };
      const reroll = (seed, signal) => runJigsawPreview(input, { ...options, seed, signal });
      const output = await runJigsawPreview(input, { ...options, seed, signal: controller.signal,
        progress: count => report(`正在拼接 · 已放置 ${count} 个模板组`) });
      if (dialog.open && request === generation) {
        await showResult({ ...output, reroll });
        dialog.close();
      }
    } catch (error) {
      if (!controller.signal.aborted) report(error.message, true);
    }
    finally {
      dialog.removeEventListener('close', cancel);
      loading = false;
      folder.disabled = configFile.disabled = false;
      updateSources();
    }
  });

  return () => {
    const previous = select.value;
    active = currentTemplate();
    updateSources();
    if (previous !== select.value) void defaults();
    dialog.showModal();
  };
}
