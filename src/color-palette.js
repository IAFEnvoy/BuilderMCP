import { searchBlockColors } from './block-colors.js';
import { colorHex } from './lab-color.js';

export function bindColorPalette(catalog, chooseBrush) {
  const dialog = document.getElementById('color-palette-dialog');
  const form = document.getElementById('color-palette-form');
  const hex = document.getElementById('color-palette-hex');
  const picker = document.getElementById('color-palette-picker');
  const limit = document.getElementById('color-palette-limit');
  const shape = document.getElementById('color-palette-shape');
  const status = document.getElementById('color-palette-status');
  const results = document.getElementById('color-palette-results');
  let request = 0;

  function resultRow(item) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'color-palette-match';
    button.addEventListener('click', () => {
      chooseBrush(item.state);
      dialog.close();
    });
    const swatch = document.createElement('span');
    swatch.className = 'color-palette-swatch';
    swatch.style.backgroundColor = item.color;
    swatch.title = item.color;
    const block = document.createElement('span');
    block.className = 'color-palette-block';
    const name = document.createElement('strong');
    name.textContent = item.label;
    name.title = item.label;
    const id = document.createElement('small');
    id.textContent = item.name;
    id.title = item.name;
    block.append(name, id);
    const score = document.createElement('span');
    score.className = 'color-palette-score';
    const similarity = document.createElement('strong');
    similarity.textContent = item.similarity.toFixed(2) + '%';
    similarity.setAttribute('aria-label', '相似度 ' + similarity.textContent);
    const distance = document.createElement('small');
    distance.textContent = 'ΔE ' + item.deltaE.toFixed(2);
    score.append(similarity, distance);
    button.append(swatch, block, score);
    row.append(button);
    return row;
  }

  async function refresh() {
    if (!dialog.open) return;
    const current = ++request;
    const source = catalog();
    const full_block = shape.value ? shape.value === 'full' : undefined;
    results.replaceChildren();
    status.textContent = '正在匹配方块颜色…';
    try {
      const { color, total, items } = await searchBlockColors(source, { color: hex.value, limit: limit.valueAsNumber, full_block });
      if (current !== request || !dialog.open) return;
      if (items.length) {
        status.textContent = `${color} · 显示 ${items.length} / ${total.toLocaleString()} 个匹配方块`;
        results.append(...items.map(resultRow));
        results.scrollTop = 0;
      } else {
        status.textContent = source.blocks.size ? '没有符合条件的方块。' : '请先导入包含方块模型和纹理的资源包。';
      }
    } catch (error) {
      if (current === request && dialog.open) status.textContent = error.message;
    }
  }

  document.getElementById('open-color-palette').addEventListener('click', () => {
    dialog.showModal();
    void refresh();
  });
  picker.addEventListener('input', () => { hex.value = picker.value.toUpperCase(); });
  hex.addEventListener('input', () => {
    try { picker.value = colorHex(hex.value); } catch { /* Wait for a complete hex color. */ }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void refresh();
  });
  return refresh;
}
