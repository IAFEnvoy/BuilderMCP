import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { boxBetween, boundsOf, cellKey, MAX_COORDINATE } from './scene.js';
import { applyTexture, buildGeometry, connectedModelFaces, faceNeighbors, materialKey, modelOcclusion, tintFor } from './model-geometry.js';
import { connectFaces } from './connected-textures.js';
import { BlockTextureArrays, CHUNK_SIZE, mergeChunkMesh } from './chunk-mesh.js';
import { createTexturePlayer } from './texture-animation.js';

const Y_UP = new THREE.Vector3(0, 1, 0);
const ZERO = new THREE.Vector3();
export const DEFAULT_CAMERA_PRESET = 'angled';
const VIEWS = {
  angled: [1.32, 1.02, 1.65], isometric: [1, 1, 1],
  front: [0, 0, 1], right: [1, 0, 0], top: [0, 1, 0.0002],
};
const FIELD_OF_VIEW = 35;
const HALF_FOV_TANGENT = Math.tan(THREE.MathUtils.degToRad(FIELD_OF_VIEW / 2));
const MIN_CAMERA_DISTANCE = 0.75;
const MAX_CAMERA_DISTANCE = 4_000_000;
const CLICK_TOLERANCE = 5;
const FPS_SAMPLE_MS = 500;
const chunkIndex = n => Math.floor(n / CHUNK_SIZE);
const chunkKey = (x, y, z) => [chunkIndex(x), chunkIndex(y), chunkIndex(z)].join(',');

function presetDirection(preset) {
  if (!Object.hasOwn(VIEWS, preset)) throw new Error('未知视角。');
  return new THREE.Vector3(...VIEWS[preset]).normalize();
}

function workGrid() {
  const geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      anchor: { value: new THREE.Vector2() }, distance: { value: 26 },
      fine: { value: new THREE.Color('#536375') }, major: { value: new THREE.Color('#71869c') },
    },
    vertexShader: `
      varying vec2 point;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        point = world.xz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      varying vec2 point;
      uniform vec2 anchor;
      uniform float distance;
      uniform vec3 fine;
      uniform vec3 major;
      float lineGrid(vec2 p, float stepSize) {
        vec2 coord = p / stepSize;
        vec2 pixel = max(vec2(0.00001), fwidth(coord));
        vec2 edges = abs(fract(coord - 0.5) - 0.5) / pixel;
        return (1.0 - clamp(min(edges.x, edges.y), 0.0, 1.0)) * (1.0 - smoothstep(0.28, 0.85, max(pixel.x, pixel.y)));
      }
      void main() {
        float detail = lineGrid(point, 1.0) * 0.56;
        float emphasis = lineGrid(point, 5.0) * 0.73;
        float fade = 1.0 - smoothstep(distance * 0.32, distance, length(point - anchor));
        gl_FragColor = vec4(mix(fine, major, emphasis), max(detail, emphasis) * fade);
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 1;
  return mesh;
}

function outline(color, opacity = 0.94) {
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const geometry = new THREE.EdgesGeometry(cube);
  cube.dispose();
  const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false });
  const line = new THREE.LineSegments(geometry, material);
  line.visible = false;
  line.renderOrder = 4;
  return line;
}

function searchOutline(position) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', position.clone());
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color('#9eb4ff') } },
    transparent: true, depthTest: false, depthWrite: false,
    vertexShader: `
      attribute vec3 cell;
      void main() {
        vec3 point = position * 1.024 + cell + vec3(0.5);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(point, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      void main() {
        gl_FragColor = vec4(color, 0.85);
        #include <colorspace_fragment>
      }
    `,
  });
  const lines = new THREE.LineSegments(geometry, material);
  lines.renderOrder = 3;
  // The box geometry's bounds do not include the instance offsets.
  lines.frustumCulled = false;
  return lines;
}

function showBox(object, box) {
  object.visible = Boolean(box);
  if (!box) return;
  object.position.fromArray(box.min.map((min, i) => min + box.size[i] / 2));
  object.scale.fromArray(box.size.map(n => n + 0.014));
}

export class Viewport {
  #fpsFrames = 0;
  #fpsSampleStart = null;

  constructor(host, build, catalog, callbacks) {
    this.host = host;
    this.build = build;
    this.catalog = catalog;
    this.callbacks = callbacks;
    this.world = new THREE.Scene();
    this.perspectiveCamera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.05, 4096);
    this.orthographicCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.05, 4096);
    this.camera = this.perspectiveCamera;
    this.camera.position.set(14, 10, 17);
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.canvas = this.renderer.domElement;
    this.canvas.setAttribute('aria-label', '3D 方块场景');
    host.prepend(this.canvas);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
    this.controls.enableDamping = false;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = MIN_CAMERA_DISTANCE;
    this.controls.maxDistance = MAX_CAMERA_DISTANCE;
    this.controls.minZoom = 1 / (MAX_CAMERA_DISTANCE * HALF_FOV_TANGENT);
    this.controls.maxZoom = 1 / (MIN_CAMERA_DISTANCE * HALF_FOV_TANGENT);
    this.controls.addEventListener('change', () => this.invalidate());
    this.controls.addEventListener('start', () => { this.dragging = true; this.hoverOutline.visible = false; this.invalidate(); });
    this.controls.addEventListener('end', () => { this.dragging = false; this.invalidate(); });

    this.grid = workGrid();
    this.group = new THREE.Group();
    this.editOutlines = new THREE.Group();
    this.hoverOutline = outline('#ffd28b');
    this.selectionOutline = outline('#64d3cb');
    this.searchMatch = null;
    this.searchHighlightDirty = false;
    this.world.add(this.grid, this.group, this.editOutlines, this.hoverOutline, this.selectionOutline);
    this.chunks = new Map();
    this.views = new Map();
    this.models = new Map();
    this.modelSurfaces = new Map();
    this.textureUpdates = new Set();
    this.materials = new Map();
    this.textures = new Map();
    this.textureArrays = new BlockTextureArrays(this.renderer);
    this.animatedTextures = new Set();
    this.markers = new Set();
    this.markerRotation = new THREE.Quaternion(0, 0, 0, 0);
    this.replaying = false;
    this.layer = 0;
    this.raycaster = new THREE.Raycaster();
    this.floor = new THREE.Plane(Y_UP, 0);

    this.canvas.addEventListener('contextmenu', event => event.preventDefault());
    this.canvas.addEventListener('pointermove', event => {
      this.samplePointer = [event.clientX, event.clientY];
      const start = this.pointerStart;
      if (start?.button === 1 && start.id === event.pointerId) {
        // Keep OrbitControls from moving the camera until this is a drag.
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= CLICK_TOLERANCE) event.stopPropagation();
        else this.pointerStart = null;
      }
      this.invalidate();
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.samplePointer = null;
      this.hoverOutline.visible = false;
      this.callbacks.hover?.(null);
      this.invalidate();
    });
    this.canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 && event.button !== 1) return;
      if (event.button === 1) event.preventDefault();
      this.pointerStart = { id: event.pointerId, button: event.button, x: event.clientX, y: event.clientY };
    });
    this.canvas.addEventListener('pointerup', event => {
      const start = this.pointerStart;
      if (!start || start.id !== event.pointerId) return;
      this.pointerStart = null;
      if (start.button === event.button && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= CLICK_TOLERANCE) {
        this.callbacks.click?.(this.pick(event.clientX, event.clientY), event);
      }
    });
    this.canvas.addEventListener('pointercancel', () => { this.pointerStart = null; });

    if (callbacks.fps) {
      host.ownerDocument.addEventListener('visibilitychange', () => { this.#fpsSampleStart = null; });
    }
    this.resize();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.setBuild(build);
    this.frame(DEFAULT_CAMERA_PRESET);
  }

  setBuild(build) {
    this.unsubscribeBuild?.();
    this.build = build;
    this.unsubscribeBuild = build.onChange(change => this.sceneChanged(change));
    this.pointerStart = null;
    this.hoverOutline.visible = false;
    this.updateEditOutlines();
    this.rebuild();
  }

  updateEditOutlines() {
    for (const line of this.editOutlines.children) {
      line.geometry.dispose();
      line.material.dispose();
    }
    this.editOutlines.clear();
    for (const box of this.build.editBoxes) {
      const guide = outline('#91b8da', 0.42);
      guide.renderOrder = 3;
      showBox(guide, box);
      this.editOutlines.add(guide);
    }
  }

  resize() {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    this.perspectiveCamera.aspect = aspect;
    this.perspectiveCamera.updateProjectionMatrix();
    this.orthographicCamera.left = -aspect;
    this.orthographicCamera.right = aspect;
    this.orthographicCamera.updateProjectionMatrix();
    this.invalidate();
  }

  invalidate() {
    this.viewDirty = true;
    this.requestFrame();
  }

  requestFrame() {
    if (this.nextFrame) return;
    this.nextFrame = requestAnimationFrame(now => {
      this.nextFrame = null;
      if (this.textureUpdates.size) {
        const deadline = performance.now() + 8;
        for (const chunk of this.textureUpdates) {
          this.rebuildChunk(chunk);
          if (performance.now() >= deadline) break;
        }
        this.viewDirty = true;
      }
      const changed = this.advanceTextures(now);
      if (this.viewDirty) {
        this.viewDirty = false;
        if (this.samplePointer && !this.dragging) this.callbacks.hover?.(this.pick(...this.samplePointer));
        this.render();
      } else if (changed) {
        this.renderer.render(this.world, this.camera);
      }
      if (this.callbacks.fps) this.#sampleFps(now);
      if (this.animatedTextures.size || this.textureUpdates.size || this.callbacks.fps) this.requestFrame();
    });
  }

  #sampleFps(now) {
    if (this.#fpsSampleStart === null) {
      this.#fpsSampleStart = now;
      this.#fpsFrames = 0;
      return;
    }
    this.#fpsFrames++;
    const elapsed = now - this.#fpsSampleStart;
    if (elapsed < FPS_SAMPLE_MS) return;
    this.callbacks.fps(Math.round(this.#fpsFrames * 1000 / elapsed));
    this.#fpsSampleStart = now;
    this.#fpsFrames = 0;
  }

  advanceTextures(now) {
    if (!this.animatedTextures.size) return false;
    const tick = this.catalog.animationTick(now);
    let changed = false;
    for (const { texture, player, layer } of this.animatedTextures) {
      if (player.update(tick)) {
        if (texture.image) texture.needsUpdate = true;
        if (layer) this.textureArrays.update(layer, player.pixels);
        changed = true;
      }
    }
    return changed;
  }

  updateClippingPlanes(distance = this.controls.getDistance()) {
    const near = this.camera.isOrthographicCamera ? 0.025 : Math.max(0.025, distance / 1000);
    const far = Math.max(4096, distance * 12);
    if (near !== this.camera.near || far !== this.camera.far) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }

  get viewDistance() {
    return this.camera.isOrthographicCamera ? 1 / (this.camera.zoom * HALF_FOV_TANGENT) : this.controls.getDistance();
  }

  render() {
    this.updateClippingPlanes();
    this.updateMarkers();
    this.updateSearchOutline();
    const distance = this.viewDistance;
    this.grid.position.set(this.controls.target.x, this.layer - 0.009, this.controls.target.z);
    this.grid.scale.setScalar(Math.max(25, distance * 1.25));
    this.grid.material.uniforms.anchor.value.set(this.grid.position.x, this.grid.position.z);
    this.grid.material.uniforms.distance.value = this.grid.scale.x;
    this.renderer.render(this.world, this.camera);
    this.callbacks.orientation?.(this.camera.quaternion);
  }

  setCatalog(catalog) {
    this.catalog = catalog;
    this.clearViews();
    for (const geometries of this.models.values()) for (const { geometry } of geometries) geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    for (const { texture } of this.textures.values()) texture.dispose();
    this.textureArrays.dispose();
    this.models.clear();
    this.modelSurfaces.clear();
    this.materials.clear();
    this.textures.clear();
    for (const key of this.chunks.keys()) this.rebuildChunk(key);
    this.invalidate();
  }

  sceneChanged({ reset, changes, side, layout }) {
    if (this.replaying) return;
    if (reset) {
      this.updateEditOutlines();
      this.rebuild();
      return;
    }
    if (layout) this.updateEditOutlines();
    if (changes) {
      this.updateBlocks(changes, side);
      this.searchHighlightDirty = true;
    }
    this.updateSelection();
  }

  updateBlocks(changes, side) {
    const dirty = new Set();
    // Connected panes can also change whether a neighboring cell covers a face.
    const reach = this.catalog.connectedSheets.size ? 2 : 1;
    for (const [key, change] of changes) {
      const [x, y, z] = (change.before ?? change.after).pos;
      const chunk = chunkKey(x, y, z);
      const block = change[side];
      if (block) {
        if (!this.chunks.has(chunk)) this.chunks.set(chunk, new Map());
        this.chunks.get(chunk).set(key, block);
      } else this.chunks.get(chunk)?.delete(key);
      for (let cx = chunkIndex(x - reach); cx <= chunkIndex(x + reach); cx++) {
        for (let cy = chunkIndex(y - reach); cy <= chunkIndex(y + reach); cy++) {
          for (let cz = chunkIndex(z - reach); cz <= chunkIndex(z + reach); cz++) dirty.add(`${cx},${cy},${cz}`);
        }
      }
    }
    for (const key of dirty) this.rebuildChunk(key);
  }

  startReplay(blocks) {
    this.replaying = true;
    this.host.inert = true;
    this.controls.enabled = false;
    this.dragging = false;
    this.pointerStart = this.samplePointer = null;
    this.hoverOutline.visible = false;
    this.rebuild(blocks);
  }

  replayStep({ changes, side }) {
    this.updateBlocks(changes, side);
    this.invalidate();
  }

  stopReplay() {
    this.replaying = false;
    this.host.inert = false;
    this.controls.enabled = true;
    this.rebuild();
  }

  clearViews() {
    for (const view of this.views.values()) this.disposeView(view);
    this.views.clear();
    this.textureUpdates.clear();
    for (const source of this.textures.values()) source.waitingChunks?.clear();
  }

  disposeView(view) {
    for (const mesh of view.children) {
      this.markers.delete(mesh);
      for (const source of mesh.userData.textureSources) {
        if (--source.users === 0) this.animatedTextures.delete(source);
      }
      if (mesh.userData.ownsGeometry) mesh.geometry.dispose();
      mesh.dispose();
    }
    this.group.remove(view);
  }

  rebuild(blocks = this.build.blocks) {
    this.clearViews();
    this.chunks.clear();
    for (const [key, block] of blocks) {
      const chunk = chunkKey(...block.pos);
      if (!this.chunks.has(chunk)) this.chunks.set(chunk, new Map());
      this.chunks.get(chunk).set(key, block);
    }
    for (const key of this.chunks.keys()) this.rebuildChunk(key);
    this.searchHighlightDirty = true;
    this.updateSelection();
  }

  surfacesFor(part) {
    if (part.fluid || part.marker) return null;
    if (!this.modelSurfaces.has(part.key)) {
      const connected = connectedModelFaces(this.catalog, part);
      this.modelSurfaces.set(part.key, { connected, ...modelOcclusion(this.catalog, part, connected) });
    }
    return this.modelSurfaces.get(part.key);
  }

  rebuildChunk(key) {
    this.textureUpdates.delete(key);
    const old = this.views.get(key);
    if (old) { this.disposeView(old); this.views.delete(key); }
    const blocks = this.chunks.get(key);
    if (!blocks?.size) { this.chunks.delete(key); return; }
    const batches = new Map();
    const origin = key.split(',').map(cell => Number(cell) * CHUNK_SIZE);
    const [minX, minY, minZ] = origin;
    const blockAt = (x, y, z) => {
      const sameChunk = x >= minX && x < minX + CHUNK_SIZE && y >= minY && y < minY + CHUNK_SIZE && z >= minZ && z < minZ + CHUNK_SIZE;
      return (sameChunk ? blocks : this.chunks.get(chunkKey(x, y, z)))?.get(`${x},${y},${z}`);
    };
    const blockParts = new Map();
    const partsFor = block => {
      const cached = blockParts.get(block);
      if (cached) return cached;
      const { state, pos, blockEntity } = block;
      const parts = this.catalog.parts(state, pos, blockEntity, blockAt);
      blockParts.set(block, parts);
      return parts;
    };
    const partMasks = new Map();
    const blockMasks = new Map();
    const opaqueFaces = block => {
      if (!block) return 0;
      const cached = blockMasks.get(block);
      if (cached !== undefined) return cached;
      let mask = 0;
      for (const part of partsFor(block)) {
        let partMask = partMasks.get(part.key);
        if (partMask === undefined) {
          partMask = 0;
          const surfaces = this.surfacesFor(part);
          for (const { mask: coveredFaces, textures } of surfaces?.occluders ?? []) {
            let opaque = true;
            for (const texture of textures) {
              if (!this.catalog.textures.has(texture)) continue; // The checkerboard is opaque.
              const source = this.textureSource(texture);
              if (!source.opaque) opaque = false;
              source.waitingChunks?.add(key);
            }
            if (opaque) partMask |= coveredFaces;
          }
          partMasks.set(part.key, partMask);
        }
        mask |= partMask;
      }
      blockMasks.set(block, mask);
      return mask;
    };
    for (const block of blocks.values()) {
      const { pos, state } = block;
      const [x, y, z] = pos;
      let checked = 0;
      let hidden = 0;
      for (const part of partsFor(block)) {
        const surfaces = this.surfacesFor(part);
        const cullMask = surfaces?.cullMask ?? 0;
        const unchecked = cullMask & ~checked;
        if (unchecked) {
          for (const { offset: [dx, dy, dz], bit, opposite } of faceNeighbors) {
            if ((unchecked & bit) && (opaqueFaces(blockAt(x + dx, y + dy, z + dz)) & opposite)) hidden |= bit;
          }
          checked |= unchecked;
        }
        const hiddenMask = hidden & cullMask;
        if (hiddenMask && hiddenMask === cullMask && !surfaces.hasUnculledFaces) continue;
        const connection = surfaces?.connected.length ? connectFaces(surfaces.connected, state,
          this.catalog.blocks.get(state.name)?.state.properties, pos, blockAt) : null;
        const tint = tintFor(state.name);
        const id = `${part.key}|${tint.getHexString()}|${hiddenMask}${connection ? '|' + connection.key : ''}`;
        if (!batches.has(id)) batches.set(id, { part, tint, connection, hiddenMask, surfaces, cells: [] });
        batches.get(id).cells.push(pos);
      }
    }
    const view = new THREE.Group();
    const merged = new Map();
    const matrix = new THREE.Matrix4();
    let hasMarkers = false;
    const addInstances = (batch, cells, source, ownsGeometry, marker) => {
      const mesh = new THREE.InstancedMesh(batch.geometry, this.material(batch, source), cells.length);
      cells.forEach((pos, index) => mesh.setMatrixAt(index, matrix.makeTranslation(...pos)));
      mesh.userData.cells = cells;
      mesh.userData.textureSources = [source];
      mesh.userData.ownsGeometry = ownsGeometry;
      if (marker) {
        hasMarkers = true;
        this.markers.add(mesh);
        this.markerRotation.set(0, 0, 0, 0);
      }
      view.add(mesh);
    };
    for (const [id, { part, tint, connection, hiddenMask, surfaces, cells }] of batches) {
      const ownsGeometry = Boolean(connection || part.fluid);
      let geometries = this.models.get(id);
      if (ownsGeometry || !geometries) {
        const patches = connection?.patches ?? (hiddenMask ? new Map() : undefined);
        if (hiddenMask) {
          for (const [face, bit] of surfaces.cullFaces) if (bit & hiddenMask) patches.set(face, false);
        }
        geometries = buildGeometry(this.catalog, part, tint, false, patches);
        if (!ownsGeometry) this.models.set(id, geometries);
      }
      for (const batch of geometries) {
        const source = this.textureSource(batch.texture);
        if (!source.image) {
          source.waitingChunks.add(key);
          if (ownsGeometry) batch.geometry.dispose();
          continue;
        }
        if (!part.marker && !batch.depthLayer && !batch.doubleSided && !batch.forceTranslucent && !source.image.translucent) {
          if (source.layer === undefined) {
            source.layer = this.textureArrays.add(source.player?.image ?? source.image.image, source.texture.generateMipmaps, source.player?.pixels);
          }
          if (source.layer) {
            const { page } = source.layer;
            if (!merged.has(page)) merged.set(page, []);
            merged.get(page).push({ ...batch, cells, source, ownsGeometry });
            continue;
          }
        }
        addInstances(batch, cells, source, ownsGeometry, part.marker);
      }
    }
    for (const [page, entries] of merged) {
      if (entries.length === 1) {
        const [entry] = entries;
        addInstances(entry, entry.cells, entry.source, entry.ownsGeometry, false);
        continue;
      }
      view.add(mergeChunkMesh(entries, page.material, origin));
      for (const { geometry, ownsGeometry } of entries) if (ownsGeometry) geometry.dispose();
    }
    if (view.children.length) {
      for (const mesh of view.children) {
        for (const source of mesh.userData.textureSources) {
          source.users++;
          if (source.player) this.animatedTextures.add(source);
        }
      }
      this.views.set(key, view);
      this.group.add(view);
      view.updateMatrixWorld(true);
      view.userData.bounds = new THREE.Box3().setFromObject(view);
      if (hasMarkers) {
        // The billboard can rotate anywhere inside its block cell.
        view.userData.bounds.expandByPoint(new THREE.Vector3(...origin));
        view.userData.bounds.expandByPoint(new THREE.Vector3(minX + CHUNK_SIZE, minY + CHUNK_SIZE, minZ + CHUNK_SIZE));
      }
    }
  }

  material(batch, source) {
    const key = materialKey(batch);
    if (this.materials.has(key)) return this.materials.get(key);
    const material = new THREE.MeshBasicMaterial({ vertexColors: true });
    const { forceTranslucent, doubleSided, depthLayer } = batch;
    applyTexture({ material, texture: source.texture, forceTranslucent, doubleSided, depthLayer },
      { ...source.image, image: source.player?.image ?? source.image.image });
    this.materials.set(key, material);
    return material;
  }

  textureSource(key) {
    if (this.textures.has(key)) return this.textures.get(key);
    const catalog = this.catalog;
    const texture = new THREE.CanvasTexture();
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    const atlas = catalog.connectedSheets.has(key);
    texture.generateMipmaps = !atlas;
    texture.minFilter = atlas ? THREE.NearestFilter : THREE.NearestMipmapLinearFilter;
    texture.anisotropy = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 4);
    const source = { texture, users: 0, player: null, image: null, opaque: false, waitingChunks: new Set() };
    source.ready = catalog.textureImage(key).then(image => {
      if (this.textures.get(key) !== source) return null;
      source.image = image;
      source.opaque = image.opaque === true || image.missing === true;
      for (const chunk of source.waitingChunks) this.textureUpdates.add(chunk);
      if (source.waitingChunks.size) this.requestFrame();
      source.waitingChunks = null;
      if (image.animation) {
        source.player = createTexturePlayer(image.animation);
        source.player.update(catalog.animationTick());
        if (source.users) this.animatedTextures.add(source);
      }
      return image;
    });
    this.textures.set(key, source);
    return source;
  }

  async finishChunkUpdates() {
    while (true) {
      const loading = [...this.textures.values()].filter(source => source.waitingChunks?.size);
      if (!loading.length && !this.textureUpdates.size) return;
      await Promise.all(loading.map(source => source.ready));
      for (const chunk of this.textureUpdates) this.rebuildChunk(chunk);
    }
  }

  updateSelection() {
    showBox(this.selectionOutline, this.replaying ? null : boundsOf(this.build.selected));
    this.invalidate();
  }

  setSearchHighlight(match) {
    if (match === this.searchMatch) return;
    this.searchMatch = match;
    this.searchHighlightDirty = true;
    this.invalidate();
  }

  updateSearchOutline() {
    if (!this.searchHighlightDirty) return;
    this.searchHighlightDirty = false;
    if (!this.searchMatch || this.replaying) {
      if (this.searchOutline) this.searchOutline.visible = false;
      return;
    }
    if (!this.searchOutline) {
      this.searchOutline = searchOutline(this.selectionOutline.geometry.getAttribute('position'));
      this.world.add(this.searchOutline);
    }

    const geometry = this.searchOutline.geometry;
    const previousCells = geometry.getAttribute('cell');
    let cells = previousCells;
    const matches = new Map();
    let count = 0;
    for (const { pos, state: { name } } of this.build.blocks.values()) {
      let match = matches.get(name);
      if (match === undefined) {
        match = this.searchMatch(name);
        matches.set(name, match);
      }
      if (!match) continue;
      if (!cells || count === cells.count) {
        const capacity = Math.max(256, count * 2);
        const positions = new Float32Array(capacity * 3);
        if (cells) positions.set(cells.array);
        cells = new THREE.InstancedBufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
      }
      cells.setXYZ(count++, ...pos);
    }
    if (cells !== previousCells) {
      // Release the old GPU buffer and reset Three.js's cached instance capacity.
      geometry.dispose();
      geometry.setAttribute('cell', cells);
    }
    geometry.instanceCount = count;
    this.searchOutline.visible = count > 0;
    if (count) {
      cells.clearUpdateRanges();
      cells.addUpdateRange(0, count * 3);
      cells.needsUpdate = true;
    }
  }

  setHover(a, b = a, color = '#ffd28b') {
    showBox(this.hoverOutline, a && b ? boxBetween(a, b) : null);
    this.hoverOutline.material.color.set(color);
  }

  setLayer(layer) {
    this.layer = layer;
    this.floor.constant = -layer;
    this.invalidate();
  }

  toggleGrid() {
    this.grid.visible = !this.grid.visible;
    this.invalidate();
    return this.grid.visible;
  }

  updateMarkers() {
    const rotation = this.camera.quaternion;
    if (!this.markers.size || this.markerRotation.equals(rotation)) return;
    this.markerRotation.copy(rotation);
    const offset = new THREE.Vector3(0.5, 0.5, 0.5);
    offset.sub(new THREE.Vector3(0.5, 0.5, 0.5).applyQuaternion(rotation));
    const matrix = new THREE.Matrix4().makeRotationFromQuaternion(rotation);
    for (const mesh of this.markers) {
      mesh.userData.cells.forEach(([x, y, z], index) => {
        mesh.setMatrixAt(index, matrix.setPosition(x + offset.x, y + offset.y, z + offset.z));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingSphere = null;
    }
  }

  pick(x, y) {
    const rect = this.canvas.getBoundingClientRect();
    const cursor = new THREE.Vector2((x - rect.left) / rect.width * 2 - 1, -(y - rect.top) / rect.height * 2 + 1);
    this.camera.updateMatrixWorld();
    this.updateMarkers();
    this.raycaster.setFromCamera(cursor, this.camera);
    const { ray } = this.raycaster;
    const point = new THREE.Vector3();
    const candidates = [];
    for (const view of this.views.values()) {
      const bounds = view.userData.bounds;
      if (!ray.intersectBox(bounds, point)) continue;
      candidates.push({ view, distance: bounds.containsPoint(ray.origin) ? 0 : ray.origin.distanceToSquared(point) });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    let hit;
    for (const { view, distance } of candidates) {
      if (hit && distance > hit.distance ** 2) break;
      const first = this.raycaster.intersectObjects(view.children, false)[0];
      if (first && (!hit || first.distance < hit.distance)) hit = first;
    }
    if (hit) {
      const { cells, cellOrigin, faceCells } = hit.object.userData;
      const local = faceCells?.[hit.faceIndex];
      const cell = cells ? cells[hit.instanceId] : [
        cellOrigin[0] + local % CHUNK_SIZE,
        cellOrigin[1] + Math.floor(local / CHUNK_SIZE ** 2),
        cellOrigin[2] + Math.floor(local / CHUNK_SIZE) % CHUNK_SIZE,
      ];
      const normal = (this.markers.has(hit.object)
        ? hit.face.normal.clone().applyQuaternion(this.camera.quaternion)
        : hit.face.normal).toArray();
      const direction = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
      const adjacent = cell.map((n, i) => n + (i === direction ? Math.sign(normal[i]) : 0));
      return { cell, place: adjacent };
    }
    const floor = this.raycaster.ray.intersectPlane(this.floor, new THREE.Vector3());
    if (!floor || floor.distanceTo(this.camera.position) > 350 && floor.distanceTo(this.controls.target) > this.viewDistance * 2) return null;
    const place = [Math.floor(floor.x), this.layer, Math.floor(floor.z)];
    return place.every(n => Math.abs(n) <= MAX_COORDINATE) ? { cell: null, place } : null;
  }

  get projection() {
    return this.camera.isOrthographicCamera ? 'orthographic' : 'perspective';
  }

  setProjection(projection) {
    if (this.replaying) throw new Error('回放期间相机视角固定。');
    if (projection !== 'perspective' && projection !== 'orthographic') throw new Error('未知投影方式。');
    if (projection === this.projection) return;

    // Match the visible height at the orbit target when switching projection.
    const distance = this.viewDistance;
    const offset = this.camera.position.clone().sub(this.controls.target);
    const orthographic = projection === 'orthographic';
    this.camera = orthographic ? this.orthographicCamera : this.perspectiveCamera;
    this.camera.position.copy(this.controls.target).add(offset.setLength(distance));
    if (orthographic) this.camera.zoom = 1 / (distance * HALF_FOV_TANGENT);
    this.camera.updateProjectionMatrix();
    this.controls.object = this.camera;
    this.controls.update();
    this.invalidate();
  }

  rotateToPreset(preset) {
    if (this.replaying) throw new Error('回放期间相机视角固定。');
    const direction = presetDirection(preset);
    const distance = this.controls.getDistance();
    this.camera.position.copy(this.controls.target).addScaledVector(direction, distance);
    this.controls.update();
    this.invalidate();
  }

  frame(preset, projection = preset === 'isometric' ? 'orthographic' : this.projection) {
    const eye = preset === undefined
      ? this.camera.position.clone().sub(this.controls.target).normalize()
      : presetDirection(preset);
    this.setProjection(projection);
    const bounds = this.build.frameBounds ?? { min: [-3, -1, -3], max: [3, 2, 3], size: [7, 4, 7] };
    const target = new THREE.Vector3(...bounds.min.map((n, i) => n + bounds.size[i] / 2));
    const right = Y_UP.clone().cross(eye).normalize();
    const up = eye.clone().cross(right);
    const aspect = this.perspectiveCamera.aspect;
    const orthographic = this.camera.isOrthographicCamera;
    let distance = 3;
    let halfHeight = distance * HALF_FOV_TANGENT;
    for (const x of [bounds.min[0], bounds.max[0] + 1]) {
      for (const y of [bounds.min[1], bounds.max[1] + 1]) {
        for (const z of [bounds.min[2], bounds.max[2] + 1]) {
          const corner = new THREE.Vector3(x, y, z).sub(target);
          const widthFit = Math.abs(corner.dot(right)) / (aspect * 0.91);
          const heightFit = Math.abs(corner.dot(up)) / 0.83;
          const extent = Math.max(widthFit, heightFit);
          halfHeight = Math.max(halfHeight, extent);
          const requiredDistance = orthographic ? corner.length() + 1 : corner.dot(eye) + extent / HALF_FOV_TANGENT;
          distance = Math.max(distance, requiredDistance);
        }
      }
    }
    if (orthographic) {
      this.camera.zoom = 1 / halfHeight;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.copy(target).addScaledVector(eye, distance);
    this.controls.target.copy(target);
    this.controls.update();
    this.invalidate();
  }

  setCamera(position, target, projection = this.projection) {
    for (const vector of [position, target]) {
      if (!Array.isArray(vector) || vector.length !== 3 || vector.some(n => !Number.isFinite(n) || Math.abs(n) > 5_000_000)) throw new Error('相机需要有效的三维坐标。');
    }
    const camera = new THREE.Vector3(...position);
    const lookAt = new THREE.Vector3(...target);
    const distance = camera.distanceTo(lookAt);
    if (distance < MIN_CAMERA_DISTANCE) throw new Error('相机距离目标至少 0.75 格。');
    this.setProjection(projection);
    if (this.camera.isOrthographicCamera) {
      this.camera.zoom = 1 / (Math.min(distance, MAX_CAMERA_DISTANCE) * HALF_FOV_TANGENT);
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.copy(camera);
    this.controls.target.copy(lookAt);
    this.controls.update();
    this.invalidate();
  }

  cameraInfo() {
    return {
      position: this.camera.position.toArray(), target: this.controls.target.toArray(), projection: this.projection,
      ...(this.camera.isOrthographicCamera ? { height: 2 / this.camera.zoom } : { fov: this.camera.fov }),
    };
  }

  restoreCamera({ position, target, projection, height }) {
    this.setCamera(position, target, projection);
    if (this.camera.isOrthographicCamera) {
      this.camera.zoom = 2 / height;
      this.camera.updateProjectionMatrix();
    }
  }

  blockPreviewCamera(followCamera) {
    const camera = followCamera && this.camera.isOrthographicCamera
      ? new THREE.OrthographicCamera()
      : new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1);
    if (followCamera) {
      camera.quaternion.copy(this.camera.quaternion);
    } else {
      camera.position.fromArray(VIEWS[DEFAULT_CAMERA_PRESET]);
      camera.lookAt(ZERO);
    }
    return camera;
  }

  async capture(maxWidth = 1440, { transparent = false } = {}) {
    if (!Number.isInteger(maxWidth) || maxWidth < 256 || maxWidth > 1920) throw new Error('截图宽度需要是 256 至 1920 的整数。');
    await this.finishChunkUpdates();
    this.advanceTextures();
    if (transparent) return this.captureBuilding(maxWidth);
    this.hoverOutline.visible = false;
    this.render();
    const scale = Math.min(1, maxWidth / this.canvas.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(this.canvas.width * scale));
    canvas.height = Math.max(1, Math.round(this.canvas.height * scale));
    const ctx = canvas.getContext('2d');
    const [w, h] = [canvas.width, canvas.height];
    const bg = ctx.createRadialGradient(w * 0.53, h * 0.44, 0, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.62);
    bg.addColorStop(0, '#28343f');
    bg.addColorStop(1, '#181e27');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(this.canvas, 0, 0, w, h);
    this.invalidate();
    return { data: canvas.toDataURL('image/png').split(',')[1], width: w, height: h };
  }

  captureBuilding(maxEdge) {
    const { x: width, y: height } = this.renderer.getSize(new THREE.Vector2());
    const scale = maxEdge / Math.max(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    this.updateClippingPlanes();
    this.drawBuilding(canvas, this.camera);
    return { data: canvas.toDataURL('image/png').split(',')[1], width: canvas.width, height: canvas.height };
  }

  createReplayCapture(maxEdge) {
    const { x: width, y: height } = this.renderer.getSize(new THREE.Vector2());
    const evenEdge = maxEdge - maxEdge % 2;
    const scale = evenEdge / Math.max(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(2, 2 * Math.round(width * scale / 2));
    canvas.height = Math.max(2, 2 * Math.round(height * scale / 2));
    this.updateClippingPlanes();
    const camera = this.camera.clone();
    const start = performance.now();
    const draw = async (elapsed, signal) => {
      await this.finishChunkUpdates();
      signal.throwIfAborted();
      this.advanceTextures(start + elapsed);
      this.drawBuilding(canvas, camera, '#202934');
    };
    return { canvas, draw };
  }

  drawBuilding(canvas, camera, background) {
    const { x: width, y: height } = this.renderer.getSize(new THREE.Vector2());
    const pixelRatio = this.renderer.getPixelRatio();
    // Render the building group directly to preserve alpha and exclude editor guides.
    this.renderer.setDrawingBufferSize(canvas.width, canvas.height, 1);
    for (const mesh of this.markers) mesh.visible = false;
    try {
      this.renderer.render(this.group, camera);
      const context = canvas.getContext('2d');
      if (background) {
        context.fillStyle = background;
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.drawImage(this.canvas, 0, 0);
    } finally {
      for (const mesh of this.markers) mesh.visible = true;
      this.renderer.setDrawingBufferSize(width, height, pixelRatio);
      this.invalidate();
    }
  }
}

export function drawCompass(canvas, quaternion, endpoints) {
  const context = canvas.getContext('2d');
  const size = canvas.width;
  const center = size / 2;
  const axes = [
    ['right', 'X', '#f19a8d', new THREE.Vector3(1, 0, 0)],
    ['top', 'Y', '#a0d9a6', Y_UP.clone()],
    ['front', 'Z', '#95bdf6', new THREE.Vector3(0, 0, 1)],
  ];
  const inverse = quaternion.clone().invert();
  axes.forEach(([, , , vector]) => vector.applyQuaternion(inverse));
  axes.sort((a, b) => a[3].z - b[3].z);
  context.clearRect(0, 0, size, size);
  context.lineWidth = 2;
  for (const [index, [view, label, color, { x, y, z }]] of axes.entries()) {
    const dx = center + x * size * 0.34;
    const dy = center - y * size * 0.34;
    const endpoint = endpoints.get(view);
    endpoint.style.left = `${dx / size * 100}%`;
    endpoint.style.top = `${dy / size * 100}%`;
    endpoint.style.zIndex = String(index + 1);
    context.globalAlpha = z < -0.01 ? 0.54 : 1;
    context.strokeStyle = color;
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(center, center);
    context.lineTo(dx, dy);
    context.stroke();
    context.beginPath();
    context.arc(dx, dy, 8, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#1c222a';
    context.font = 'bold 10px ui-monospace, monospace';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, dx, dy + 0.5);
  }
  context.globalAlpha = 1;
}
