import { Vector3 } from 'three';
import { connectFaces } from './connected-textures.js';
import { colorHex, deltaE2000, hexToLinear, linearToHex, linearToLab, srgbToLinear } from './lab-color.js';
import { buildGeometry, connectedModelFaces, tintFor } from './model-geometry.js';

const catalogColors = new WeakMap();
const origin = [0, 0, 0];
const epsilon = 1e-6;
const clamp = value => Math.min(1, Math.max(0, value));
const yieldToUi = () => new Promise(resolve => setTimeout(resolve, 0));
const sampleSize = 128;

function boundaryRectangle(vertices, normal, planes) {
  const axis = normal.toArray().findIndex(value => Math.abs(value) > 1 - epsilon);
  if (axis < 0) return;
  const side = normal.getComponent(axis) > 0 ? 1 : 0;
  if (vertices.some(vertex => Math.abs(vertex.getComponent(axis) - side) > epsilon)) return;
  const u = vertices.map(vertex => vertex.getComponent((axis + 1) % 3));
  const v = vertices.map(vertex => vertex.getComponent((axis + 2) % 3));
  const [left, right, top, bottom] = [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)];
  if (vertices.some((_, index) =>
    Math.min(Math.abs(u[index] - left), Math.abs(u[index] - right)) > epsilon ||
    Math.min(Math.abs(v[index] - top), Math.abs(v[index] - bottom)) > epsilon)) return;
  planes[axis * 2 + side].push([clamp(left), clamp(right), clamp(top), clamp(bottom)]);
}

function coversUnitFace(rectangles) {
  if (rectangles.some(([left, right, top, bottom]) =>
    left <= epsilon && right >= 1 - epsilon && top <= epsilon && bottom >= 1 - epsilon)) return true;
  if (rectangles.length < 2) return false;
  const edges = [...new Set([0, 1, ...rectangles.flatMap(([left, right]) => [left, right])])].sort((a, b) => a - b);
  const topFirst = [...rectangles].sort((a, b) => a[2] - b[2]);
  for (let index = 1; index < edges.length; index++) {
    if (edges[index] - edges[index - 1] <= epsilon) continue;
    const x = (edges[index] + edges[index - 1]) / 2;
    let covered = 0;
    for (const [left, right, top, bottom] of topFirst) {
      if (top > covered + epsilon) break;
      if (left <= x && right >= x) covered = Math.max(covered, bottom);
    }
    if (covered < 1 - epsilon) return false;
  }
  return true;
}

function collectBlock(catalog, block, textures) {
  const entry = { block, fullBlock: false, rgb: [0, 0, 0], weight: 0 };
  const planes = Array.from({ length: 6 }, () => []);
  const vertices = Array.from({ length: 4 }, () => new Vector3());
  const ab = new Vector3();
  const ac = new Vector3();
  const ad = new Vector3();
  const normal = new Vector3();
  const tint = tintFor(block.name);
  for (const part of catalog.parts(block.state, origin)) {
    if (part.placeholder || part.marker) continue;
    const connected = connectedModelFaces(catalog, part);
    const patches = connected.length ? connectFaces(connected, block.state, block.state.properties, origin, () => null).patches : undefined;
    for (const { texture, geometry } of buildGeometry(catalog, part, tint, true, patches)) {
      const { position, uv, color } = geometry.attributes;
      for (let start = 0; start < position.count; start += 4) {
        vertices.forEach((vertex, offset) => vertex.fromBufferAttribute(position, start + offset));
        const [a, b, c, d] = vertices;
        ab.subVectors(b, a);
        ac.subVectors(c, a);
        ad.subVectors(d, a);
        normal.crossVectors(ab, ac);
        const area = (normal.length() + ac.cross(ad).length()) / 2;
        if (area <= epsilon) continue;
        if (!part.fluid) boundaryRectangle(vertices, normal.normalize(), planes);
        if (typeof texture !== 'string') continue;

        const u = vertices.map((_, offset) => uv.getX(start + offset));
        const v = vertices.map((_, offset) => 1 - uv.getY(start + offset));
        const bounds = [Math.min(...u), Math.min(...v), Math.max(...u), Math.max(...v)].map(value => clamp(value));
        const key = bounds.map(value => Math.round(value / epsilon)).join(',');
        if (!textures.has(texture)) textures.set(texture, new Map());
        const regions = textures.get(texture);
        if (!regions.has(key)) regions.set(key, { bounds, faces: [] });
        regions.get(key).faces.push({ entry, area, tint: [color.getX(start), color.getY(start), color.getZ(start)] });
      }
      geometry.dispose();
    }
  }
  entry.fullBlock = planes.every(coversUnitFace);
  return entry;
}

function textureSpan(min, max, size) {
  const start = Math.min(size - 1, Math.floor(min * size + epsilon));
  const end = Math.min(size, Math.ceil(max * size - epsilon));
  return [start, Math.max(1, end - start)];
}

function sampleRegion(context, image, [left, top, right, bottom]) {
  const [x, width] = textureSpan(left, right, image.width);
  const [y, height] = textureSpan(top, bottom, image.height);
  const w = Math.min(width, sampleSize);
  const h = Math.min(height, sampleSize);
  context.clearRect(0, 0, w, h);
  context.drawImage(image, x, y, width, height, 0, 0, w, h);
  const { data } = context.getImageData(0, 0, w, h);
  const rgb = [0, 0, 0];
  let alpha = 0;
  for (let i = 0; i < data.length; i += 4) {
    const weight = data[i + 3];
    alpha += weight;
    for (let channel = 0; channel < 3; channel++) rgb[channel] += srgbToLinear[data[i + channel]] * weight;
  }
  const scale = 1 / (255 * w * h);
  return { rgb: rgb.map(value => value * scale), alpha: alpha * scale };
}

async function indexColors(catalog) {
  const textures = new Map();
  const entries = [];
  let updated = performance.now();
  for (const block of catalog.blocks.values()) {
    entries.push(collectBlock(catalog, block, textures));
    if (performance.now() - updated > 16) {
      await yieldToUi();
      updated = performance.now();
    }
  }
  if (!textures.size) return [];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = sampleSize;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  const collectTexture = async ([texture, regions]) => {
    const source = await catalog.image(texture, { firstFrameOnly: true });
    if (!source) return;
    for (const { bounds, faces } of regions.values()) {
      const { rgb, alpha } = sampleRegion(context, source.image, bounds);
      for (const face of faces) {
        const { entry, area, tint } = face;
        entry.weight += alpha * area;
        for (let channel = 0; channel < 3; channel++) entry.rgb[channel] += rgb[channel] * tint[channel] * area;
      }
    }
  };
  const sources = [...textures];
  for (let index = 0; index < sources.length; index += 8) {
    await Promise.all(sources.slice(index, index + 8).map(collectTexture));
    if (performance.now() - updated > 16) {
      await yieldToUi();
      updated = performance.now();
    }
  }
  return entries.filter(entry => entry.weight > 0).map(({ block, fullBlock, rgb, weight }) => {
    const linear = rgb.map(value => value / weight);
    return { block, fullBlock, color: linearToHex(linear), lab: linearToLab(linear) };
  });
}

export async function searchBlockColors(catalog, { color, limit = 20, full_block } = {}) {
  color = colorHex(color);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('显示数量必须是 1–100 的整数。');
  if (full_block !== undefined && typeof full_block !== 'boolean') throw new Error('full_block must be a boolean.');
  if (!catalogColors.has(catalog)) {
    catalogColors.set(catalog, indexColors(catalog).catch(error => {
      catalogColors.delete(catalog);
      throw error;
    }));
  }
  const lab = linearToLab(hexToLinear(color));
  const entries = await catalogColors.get(catalog);
  const matches = entries.filter(({ fullBlock }) => full_block === undefined || fullBlock === full_block)
    .map(entry => ({ ...entry, deltaE: deltaE2000(lab, entry.lab) }))
    .sort((a, b) => a.deltaE - b.deltaE || a.block.name.localeCompare(b.block.name, 'en'));
  const items = matches.slice(0, limit).map(({ block: { name, label, state }, fullBlock, color, deltaE }) => ({
    name, label, state, fullBlock, color, deltaE: Number(deltaE.toFixed(2)),
    similarity: Number(Math.max(0, 100 - deltaE).toFixed(2)),
  }));
  return { color, total: matches.length, items };
}
