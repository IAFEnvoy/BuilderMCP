import * as THREE from 'three';

export const CHUNK_SIZE = 16;
const MAX_ARRAY_BYTES = 4 * 1024 * 1024;

export class BlockTextureArrays {
  #pages = new Map();

  constructor(renderer) {
    const gl = renderer.getContext();
    this.layers = Math.min(256, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS));
    this.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 4);
  }

  add(image, mipmaps, animatedPixels) {
    const { width, height } = image;
    if (width < 1 || height < 1 || Math.max(width, height) > 128) return null;
    const pixels = animatedPixels ?? image.getContext?.('2d')?.getImageData(0, 0, width, height).data;
    if (!pixels) return null;
    const key = `${width},${height},${mipmaps},${Boolean(animatedPixels)}`;
    let pages = this.#pages.get(key);
    if (!pages) this.#pages.set(key, pages = []);
    let page = pages.at(-1);
    if (!page || page.used === page.capacity) {
      const stride = width * height * 4;
      const capacity = Math.min(this.layers, Math.floor(MAX_ARRAY_BYTES / stride));
      const texture = new THREE.DataArrayTexture(new Uint8Array(stride * capacity), width, height, capacity);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.generateMipmaps = mipmaps;
      texture.minFilter = mipmaps ? THREE.NearestMipmapLinearFilter : THREE.NearestFilter;
      texture.anisotropy = this.anisotropy;
      const material = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, alphaTest: 0.5 });
      material.onBeforeCompile = useTextureArray;
      page = { capacity, stride, texture, material, used: 0 };
      pages.push(page);
    }
    const layer = { page, index: page.used++ };
    this.update(layer, pixels);
    return layer;
  }

  update({ page, index }, pixels) {
    const { texture, stride } = page;
    texture.image.data.set(pixels, index * stride);
    texture.addLayerUpdate(index);
    texture.needsUpdate = true;
  }

  dispose() {
    for (const pages of this.#pages.values()) {
      for (const page of pages) {
        page.material.dispose();
        page.texture.dispose();
      }
    }
    this.#pages.clear();
  }
}

function useTextureArray(shader) {
  shader.vertexShader = shader.vertexShader
    .replace('#include <uv_pars_vertex>', '#include <uv_pars_vertex>\nattribute float textureLayer;\nflat varying float vTextureLayer;')
    .replace('#include <uv_vertex>', '#include <uv_vertex>\nvTextureLayer = textureLayer;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <map_pars_fragment>', 'uniform highp sampler2DArray map;\nflat varying float vTextureLayer;')
    .replace('#include <map_fragment>', 'diffuseColor *= texture(map, vec3(vMapUv.x, 1.0 - vMapUv.y, vTextureLayer));');
}

export function mergeChunkMesh(entries, material, origin) {
  let vertices = 0;
  let indices = 0;
  for (const { geometry, cells } of entries) {
    vertices += geometry.attributes.position.count * cells.length;
    indices += geometry.index.count * cells.length;
  }
  const position = new Float32Array(vertices * 3);
  const color = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const layers = new Uint8Array(vertices);
  const index = vertices > 65_535 ? new Uint32Array(indices) : new Uint16Array(indices);
  const faceCells = new Uint16Array(indices / 3);
  let vertexOffset = 0;
  let indexOffset = 0;
  const textureSources = new Set();
  for (const { geometry, cells, source } of entries) {
    const { position: template, uv: templateUv, color: templateColor } = geometry.attributes;
    const templateIndex = geometry.index.array;
    textureSources.add(source);
    for (const cell of cells) {
      const x = cell[0] - origin[0];
      const y = cell[1] - origin[1];
      const z = cell[2] - origin[2];
      let offset = vertexOffset * 3;
      for (let i = 0; i < template.array.length; i += 3) {
        position[offset++] = x + template.array[i];
        position[offset++] = y + template.array[i + 1];
        position[offset++] = z + template.array[i + 2];
      }
      color.set(templateColor.array, vertexOffset * 3);
      uv.set(templateUv.array, vertexOffset * 2);
      layers.fill(source.layer.index, vertexOffset, vertexOffset + template.count);
      for (let i = 0; i < templateIndex.length; i++) index[indexOffset + i] = vertexOffset + templateIndex[i];
      const localCell = x + CHUNK_SIZE * (z + CHUNK_SIZE * y);
      faceCells.fill(localCell, indexOffset / 3, (indexOffset + templateIndex.length) / 3);
      indexOffset += templateIndex.length;
      vertexOffset += template.count;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('textureLayer', new THREE.BufferAttribute(layers, 1));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingBox();
  geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.fromArray(origin);
  mesh.userData.faceCells = faceCells;
  mesh.userData.cellOrigin = origin;
  mesh.userData.textureSources = textureSources;
  mesh.userData.ownsGeometry = true;
  return mesh;
}
