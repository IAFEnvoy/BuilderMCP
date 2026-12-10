import catalog from './vanilla-block-entity-schemas.json' with { type: 'json' };

const kinds = new Map(Object.entries(catalog).flatMap(([kind, schema]) =>
  schema['x-blocks'].map(block => ['minecraft:' + block, kind])));
const hasTwoSidedSigns = 3463;
const directText = 4325;

export const vanillaBlockEntityKind = name => kinds.get(name) ?? null;

export function vanillaSchema(kind, version) {
  const schema = catalog[kind];
  if (!schema) return null;
  const { 'x-blocks': blocks, 'x-legacy-id': legacyId, properties, ...publicSchema } = schema;
  const active = Object.entries(properties).flatMap(([key, field]) => {
    if (version < (field['x-nbt-since'] ?? 0) || version >= (field['x-nbt-until'] ?? Infinity)) return [];
    const [, type] = binding(field, key, version);
    const maximum = { byte: 127, short: 32767 }[type];
    return [[key, maximum === undefined ? field : { ...field,
      minimum: Math.max(-maximum - 1, field.minimum), maximum: Math.min(maximum, field.maximum) }]];
  });
  return { ...publicSchema, properties: Object.fromEntries(active) };
}

function binding(field, key, version) {
  const legacy = field['x-nbt-before'];
  if (legacy && version < legacy.version) return [legacy.key, legacy.type ?? field['x-nbt-type']];
  return [field['x-nbt-key'] ?? key, field['x-nbt-type']];
}

const typed = (type, value) => ({ type, value });

function plainText(tag, version) {
  if (version >= directText && tag?.type === 'compound' && tag.value.text?.type === 'string' &&
    Object.keys(tag.value).length === 1) return tag.value.text.value;
  if (tag?.type !== 'string') return undefined;
  if (version >= directText) return tag.value;
  try {
    const text = JSON.parse(tag.value);
    if (typeof text === 'string') return text;
    if (typeof text?.text === 'string' && Object.keys(text).length === 1) return text.text;
  } catch { /* Leave rich or unrecognized components in their original NBT. */ }
  return undefined;
}

function writeText(text, version) {
  return typed('string', version >= directText ? text : JSON.stringify({ text }));
}

function valueOf(tag, type, version) {
  if (!tag) return undefined;
  const { value } = tag;
  if (type === 'text') return plainText(tag, version);
  if (type === 'boolean') return tag.type === 'byte' ? Boolean(value) : undefined;
  if (type === 'position_compound') {
    const coordinates = ['X', 'Y', 'Z'].map(key => value?.[key]?.value);
    return tag.type === 'compound' && coordinates.every(Number.isInteger) ? coordinates : undefined;
  }
  if (type.endsWith('_list')) {
    const item = { int_list: 'int', string_list: 'string', compound_list: 'compound' }[type];
    if (tag.type === 'list' && value.every(entry => entry.type === item)) return value.map(entry => entry.value);
    return undefined;
  }
  return tag.type === type ? value : undefined;
}

function fieldTag(value, type, version) {
  if (type === 'text') return writeText(value, version);
  if (type === 'boolean') return typed('byte', Number(value));
  if (type === 'position_compound') {
    return typed('compound', Object.fromEntries(['X', 'Y', 'Z'].map((key, index) => [key, typed('int', value[index])])));
  }
  if (type.endsWith('_list')) {
    const item = { int_list: 'int', string_list: 'string', compound_list: 'compound' }[type];
    return typed('list', value.map(value => typed(item, value)));
  }
  return typed(type, value);
}

function signSide(tags, side, version) {
  if (version < hasTwoSidedSigns) {
    return {
      messages: [1, 2, 3, 4].map(line => tags['Text' + line]),
      color: tags.Color, glowing: tags.GlowingText,
    };
  }
  const body = tags[side + '_text']?.value;
  return { messages: body?.messages?.type === 'list' ? body.messages.value : undefined,
    color: body?.color, glowing: body?.has_glowing_text };
}

function readSign(tags, version) {
  const result = {};
  for (const side of version < hasTwoSidedSigns ? ['front'] : ['front', 'back']) {
    const { messages, color, glowing } = signSide(tags, side, version);
    const text = messages?.map(tag => plainText(tag, version));
    if (text?.some(line => line !== undefined)) result[side + 'Text'] = text.map(line => line ?? '');
    if (color?.type === 'string') result[side + 'Color'] = color.value;
    if (glowing?.type === 'byte') result[side + 'Glowing'] = Boolean(glowing.value);
  }
  if (tags.is_waxed?.type === 'byte') result.waxed = Boolean(tags.is_waxed.value);
  if (tags.allow_op_features?.type === 'byte') result.allowOperatorFeatures = Boolean(tags.allow_op_features.value);
  return result;
}

function componentList(messages) {
  // A list containing compound components also encodes literal strings as compounds.
  const hasCompound = messages.some(message => message.type === 'compound');
  return typed('list', hasCompound ? messages.map(message => message.type === 'string'
    ? typed('compound', { text: message }) : message) : messages);
}

function updateSign(tags, previous, data, clear, version) {
  const changed = key => (clear || Object.hasOwn(data, key)) && JSON.stringify(previous[key]) !== JSON.stringify(data[key]);
  const sidePatch = (side, body, messagesKey, colorKey, glowingKey) => {
    const text = side + 'Text';
    if (changed(text)) {
      const original = body[messagesKey]?.type === 'list' ? body[messagesKey].value : undefined;
      const unchanged = index => data[text] && (data[text][index] ?? '') === previous[text]?.[index];
      const messages = Array.from({ length: 4 }, (_, index) => {
        const line = data[text]?.[index] ?? '';
        return original?.[index] && unchanged(index) ? original[index] : writeText(line, version);
      });
      body[messagesKey] = componentList(messages);
      if (body.filtered_messages?.type === 'list') {
        const filtered = body.filtered_messages.value;
        body.filtered_messages = componentList(messages.map((message, index) =>
          unchanged(index) ? filtered[index] ?? message : message));
      }
    }
    for (const [key, tag, type] of [[side + 'Color', colorKey, 'string'], [side + 'Glowing', glowingKey, 'boolean']]) {
      if (changed(key)) {
        if (data[key] === undefined) delete body[tag];
        else body[tag] = fieldTag(data[key], type, version);
      }
    }
  };
  if (version < hasTwoSidedSigns) {
    const messages = signSide(tags, 'front', version).messages;
    const body = { messages: typed('list', messages), Color: tags.Color, GlowingText: tags.GlowingText };
    sidePatch('front', body, 'messages', 'Color', 'GlowingText');
    for (const [index, message] of body.messages.value.entries()) {
      if (message) tags['Text' + (index + 1)] = message;
      if (changed('frontText') && (!data.frontText || (data.frontText[index] ?? '') !== previous.frontText?.[index])) {
        delete tags['FilteredText' + (index + 1)];
      }
    }
    for (const key of ['Color', 'GlowingText']) {
      if (body[key]) tags[key] = body[key];
      else delete tags[key];
    }
    return;
  }
  for (const side of ['front', 'back']) {
    const key = side + '_text';
    const body = { ...tags[key]?.value };
    sidePatch(side, body, 'messages', 'color', 'has_glowing_text');
    if (Object.keys(body).length) {
      body.messages ??= typed('list', Array.from({ length: 4 }, () => writeText('', version)));
      tags[key] = typed('compound', body);
    }
  }
  for (const [key, tag] of [['waxed', 'is_waxed'], ['allowOperatorFeatures', 'allow_op_features']]) {
    if (!changed(key)) continue;
    if (data[key] === undefined) delete tags[tag];
    else tags[tag] = fieldTag(data[key], 'boolean', version);
  }
}

export function readVanillaFields(schema, kind, tags, version) {
  if (!schema || !tags) return {};
  if (kind === 'sign' || kind === 'hanging_sign') return readSign(tags, version);
  const data = {};
  for (const [key, field] of Object.entries(schema.properties)) {
    const [tag, type] = binding(field, key, version);
    const value = valueOf(tags[tag], type, version);
    if (value !== undefined) data[key] = value;
  }
  return data;
}

export function writeVanillaFields(schema, kind, tags, data, clear, version, validateTag) {
  if (!schema || !Object.keys(schema.properties).length) return;
  const previous = readVanillaFields(schema, kind, tags, version);
  if (kind === 'sign' || kind === 'hanging_sign') {
    updateSign(tags, previous, data, clear, version);
  } else {
    for (const [key, field] of Object.entries(schema.properties)) {
      if (!clear && !Object.hasOwn(data, key)) continue;
      if (JSON.stringify(data[key]) === JSON.stringify(previous[key])) continue;
      const [tag, type] = binding(field, key, version);
      if (data[key] === undefined) delete tags[tag];
      else tags[tag] = validateTag(fieldTag(data[key], type, version));
    }
  }
  const legacyId = catalog[kind]['x-legacy-id'];
  if (Object.keys(tags).length) tags.id ??= typed('string', version < 704 && legacyId ? legacyId : 'minecraft:' + kind);
}
