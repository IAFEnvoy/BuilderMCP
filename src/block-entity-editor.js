import { blockEntityKind, blockEntitySchema, defaultJigsaw } from './block-entities.js';
import { effectiveNbt, readStructuredEntity } from './raw-nbt.js';
import { samePoint } from './scene.js';

export function bindBlockEntityEditor({ context, status, errorMessage }) {
  const byId = id => document.getElementById(id);
  const panel = byId('block-entity-panel');
  const form = byId('block-entity-form');
  const fields = byId('block-entity-fields');
  const formError = byId('block-entity-error');
  const raw = byId('block-entity-raw-dialog');
  const source = byId('block-entity-raw-source');
  const rawError = byId('block-entity-raw-error');
  let selected;
  let rawTarget;
  let readFields;
  const registries = {
    'minecraft:banner_pattern': { id: 'banner-pattern-ids', values: catalog => catalog.bannerPatternIds() },
    'minecraft:loot_table': { id: 'chest-loot-table-ids', values: catalog => catalog.chestLootTableIds() },
  };

  function showError(element, error) {
    element.hidden = !error;
    element.textContent = error ? errorMessage(error) : '';
  }

  function field(schema, value, required) {
    if (schema.type === 'object' && schema.properties) {
      const container = document.createElement('div');
      container.className = 'block-entity-fields';
      const children = Object.entries(schema.properties).map(([key, definition]) => {
        const binding = field(definition, value?.[key], schema.required?.includes(key) && key !== schema['x-clearWhenBlank']);
        binding.element.dataset.field = key;
        container.append(binding.element);
        return [key, binding];
      });
      return {
        element: container,
        read: () => Object.fromEntries(children.flatMap(([key, child]) => {
          const value = child.read();
          return value === undefined ? [] : [[key, value]];
        })),
      };
    }
    if (schema.type === 'array') {
      const container = document.createElement('div');
      container.className = 'block-entity-fields';
      const list = document.createElement('div');
      list.className = 'block-entity-items';
      list.setAttribute('aria-label', schema.title);
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'button subtle';
      add.textContent = '添加' + schema.title;
      const items = new Map();
      const updateAdd = () => { add.disabled = items.size >= schema.maxItems; };
      const addItem = value => {
        const row = document.createElement('div');
        row.className = 'block-entity-item';
        const child = field(schema.items, value, true);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'icon-button small danger';
        remove.textContent = '×';
        remove.setAttribute('aria-label', '移除' + schema.title);
        remove.addEventListener('click', () => {
          items.delete(row);
          row.remove();
          updateAdd();
          add.focus();
        });
        row.append(child.element, remove);
        items.set(row, child);
        list.append(row);
        updateAdd();
        return row;
      };
      for (const item of value ?? []) addItem(item);
      add.addEventListener('click', () => addItem(schema.items.type === 'string' ? '' : undefined)
        .querySelector('input, select, textarea')?.focus());
      container.append(list, add);
      return { element: container, read: () => items.size || required || value?.length === 0
        ? [...items.values()].map(item => item.read()) : undefined };
    }
    const compound = schema.type === 'object';
    const boolean = schema.type === 'boolean';
    const input = document.createElement(compound ? 'textarea' : schema.enum || boolean ? 'select' : 'input');
    if (schema.enum) {
      if (!required && schema.default === undefined) input.add(new Option('未设置', ''));
      for (const [index, option] of schema.enum.entries()) {
        const label = schema.$registry === 'minecraft:dye_color' ? context().catalog.label('minecraft:' + option + '_dye') : '';
        input.add(new Option(schema['x-enumTitles']?.[index] ?? (label && !label.startsWith('block.minecraft.') ? label : option), option));
      }
    } else if (schema.type === 'integer' || schema.type === 'number') {
      input.type = 'number';
      input.step = schema.type === 'integer' ? '1' : 'any';
      if (schema.minimum !== undefined) input.min = schema.minimum;
      if (schema.maximum !== undefined) input.max = schema.maximum;
    } else if (boolean) {
      if (!required) input.add(new Option('未设置', ''));
      input.append(new Option('是', 'true'), new Option('否', 'false'));
    } else {
      const registry = registries[schema.$registry];
      if (registry) input.setAttribute('list', registry.id);
      if (schema.maxLength) input.maxLength = schema.maxLength;
      if (schema.description) input.placeholder = schema.description;
    }
    input.value = compound && value ? JSON.stringify(value, null, 2) : value ?? schema.default ?? '';
    input.required = !schema['x-preserveWhitespace'] && Boolean(required || schema.default !== undefined);
    const label = document.createElement('label');
    label.className = 'property';
    const caption = document.createElement('span');
    caption.textContent = caption.title = schema.title;
    label.append(caption, input);
    return { element: label, read: () => {
      if (schema.type === 'integer' || schema.type === 'number') return input.value === '' ? undefined : input.valueAsNumber;
      if (boolean) return input.value === '' ? undefined : input.value === 'true';
      if (compound) return input.value.trim() ? JSON.parse(input.value) : undefined;
      if (schema['x-emptyClears'] && value !== undefined) return input.value.trim();
      if (schema['x-preserveWhitespace'] || schema['x-nbt-type'] === 'text') return input.value || (value === '' ? '' : undefined);
      return input.value.trim() || undefined;
    } };
  }

  function render(block) {
    const { scene, edition } = context(block);
    const previous = selected;
    if (selected?.scene === scene && selected?.block === block && selected.edition === edition) return;
    selected = { scene, block, edition };
    panel.hidden = !block;
    const kind = block && edition === 'java' && blockEntityKind(block.state.name);
    const schema = block && edition === 'java' && blockEntitySchema(block.state, scene.dataVersionAt(block.pos));
    if (schema && previous?.scene === scene && previous.edition === edition &&
      previous.block?.state.name === block.state.name && samePoint(previous.block.pos, block.pos) &&
      previous.block.blockEntity === block.blockEntity && previous.block.rawNbt === block.rawNbt) {
      if (kind === 'jigsaw' && !block.blockEntity) {
        const joint = fields.querySelector('[data-field="joint"] select');
        if (joint.value === defaultJigsaw(previous.block.state).joint) joint.value = defaultJigsaw(block.state).joint;
      }
      return;
    }
    form.hidden = !Object.keys(schema?.properties ?? {}).length;
    byId('block-entity-title').textContent = schema?.title ?? '方块实体';
    fields.replaceChildren();
    showError(formError);
    if (schema) {
      const binding = field(schema, readStructuredEntity(block, scene.dataVersionAt(block.pos)) ?? (kind === 'jigsaw' ? defaultJigsaw(block.state) : {}));
      fields.append(binding.element);
      readFields = () => {
        const values = binding.read();
        return schema['x-clearWhenBlank'] && !values[schema['x-clearWhenBlank']] ? null : values;
      };
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const { block, scene } = selected;
    try {
      if (scene.setBlocks([{ pos: block.pos, state: block.state, blockEntity: readFields() }])) status('已更新方块实体数据');
    } catch (error) { showError(formError, error); }
  });

  byId('open-block-entity-raw').addEventListener('click', () => {
    const { block, scene, edition } = selected;
    if (!block) return;
    rawTarget = selected;
    showError(rawError);
    byId('block-entity-raw-target').textContent = `${block.state.name} · [${block.pos.join(', ')}] · ${edition === 'java' ? 'Java' : 'Bedrock'}`;
    try {
      const tags = effectiveNbt(block, scene.dataVersionAt(block.pos), edition);
      source.value = JSON.stringify(tags ?? { id: { type: 'string', value: '' } }, null, 2);
      raw.showModal();
    } catch (error) { showError(formError, error); }
  });

  function applyRaw(clear) {
    try {
      const { block, scene, edition } = rawTarget;
      if (selected.block !== block || selected.scene !== scene) throw new Error('方块已变更，请重新打开 Raw NBT。');
      const tags = clear ? null : JSON.parse(source.value);
      if (!clear && tags === null) throw new Error('要清除数据，请使用「清除 Raw NBT」。');
      if (scene.setRawBlockNbt(block.pos, tags, edition)) status(clear ? '已清除方块实体 NBT' : '已更新方块实体 Raw NBT');
      raw.close();
    } catch (error) { showError(rawError, error); }
  }

  byId('block-entity-raw-form').addEventListener('submit', event => {
    event.preventDefault();
    applyRaw(false);
  });
  byId('clear-block-entity-raw').addEventListener('click', () => applyRaw(true));

  return {
    render,
    updateOptions() {
      const { catalog } = context();
      for (const { id, values } of Object.values(registries)) {
        const options = document.createDocumentFragment();
        for (const value of values(catalog)) options.append(new Option(value, value));
        byId(id).replaceChildren(options);
      }
    },
  };
}
