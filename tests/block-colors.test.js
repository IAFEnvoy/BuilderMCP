import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchBlockColors } from '../src/block-colors.js';
import { colorHex, deltaE2000, hexToLinear, linearToLab } from '../src/lab-color.js';
import { BlockCatalog } from '../src/resource-pack.js';

test('hex colors convert from sRGB to CIE Lab with the D65 reference white', () => {
  assert.equal(colorHex(' f00 '), '#FF0000');
  assert.deepEqual(linearToLab(hexToLinear('#FF0000')).map(channel => Number(channel.toFixed(2))), [53.24, 80.09, 67.2]);
});

test('CIEDE2000 agrees with reference data across hue wrapping and neutral colors', () => {
  const samples = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], '2.0425'],
    [[50, 2.49, -0.001], [50, -2.49, 0.001], '7.1792'],
    [[50, 2.49, -0.001], [50, -2.49, 0.0011], '7.2195'],
    [[50, 0, 0], [50, -1, 2], '2.3669'],
  ];
  for (const [first, second, expected] of samples) {
    assert.equal(deltaE2000(first, second).toFixed(4), expected);
    assert.equal(deltaE2000(second, first).toFixed(4), expected);
  }
});

test('color queries validate input before building the index and accept an empty catalog', async () => {
  const catalog = new BlockCatalog();
  await assert.rejects(searchBlockColors(catalog, { color: 'red' }), /#A84F32/);
  await assert.rejects(searchBlockColors(catalog, { color: '#abc', limit: 101 }), /1–100/);
  await assert.rejects(searchBlockColors(catalog, { color: '#abc', full_block: 'false' }), /boolean/);
  assert.deepEqual(await searchBlockColors(catalog, { color: '#abc', full_block: false }), {
    color: '#AABBCC', total: 0, items: [],
  });
});
