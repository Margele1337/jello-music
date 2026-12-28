import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { measureSigmaText, truncateSigmaText } from '../src/utils/sigmaFontAtlas.js';

const readRepoFile = (relPath) => fs.readFileSync(
  fileURLToPath(new URL(`../${relPath}`, import.meta.url)),
  'utf8'
);

const createFakeAtlas = () => ({
  size: 12,
  lineHeight: 18,
  ascent: 14,
  glyphs: {
    [65]: { x: 0, y: 0, w: 8, h: 18, adv: 8 } // 'A'
  }
});

const createMockCtx = (widths, overhangs = {}) => ({
  font: '',
  save() {},
  restore() {},
  measureText(ch) {
    return {
      width: widths[ch] ?? 12,
      actualBoundingBoxRight: overhangs[ch] ?? widths[ch] ?? 12
    };
  }
});

test('truncateSigmaText reserves fallback ellipsis ink width so trailing dots stay inside boxWidth', () => {
  const atlas = createFakeAtlas();
  // advance('…') = 10，但实际右边界墨迹宽 13：总预算应按 13 预留而非 10
  const ctx = createMockCtx({ 中: 12, '…': 10 }, { '…': 13 });
  const result = truncateSigmaText(atlas, '中中中中', 37, ctx);
  assert.equal(result, '中中…');
  // 2 个 '中' (24) + ink('…') (13) === 37 <= 37
  assert.ok(measureSigmaText(atlas, '中中', ctx) + 13 <= 37);
});

test('truncateSigmaText triggers ellipsis when trailing fallback glyph overhangs maxWidth', () => {
  const atlas = createFakeAtlas();
  // 3 个中文字符 advance = 36，但最后一个字符墨迹外溢到 38（> maxWidth 36）
  const ctx = createMockCtx({ 中: 12, '）': 12, '…': 10 }, { '）': 14, '…': 10 });
  const result = truncateSigmaText(atlas, '中中）', 36, ctx);
  assert.equal(result, '中中…');
});

test('SigmaThumbnailButton reserves horizontal padding and full lineHeight to avoid glyph clipping', () => {
  const sfc = readRepoFile('src/components/sigma/SigmaThumbnailButton.vue');
  assert.match(sfc, /:box-width="163"/);
  assert.match(sfc, /:box-height="18"/);
  assert.match(sfc, /left:\s*10px;\s*\r?\n\s*right:\s*10px;/);
});

test('UI uses bundled Inter Variable + Noto Sans SC Variable vector fonts', () => {
  const mainJs = readRepoFile('src/main.js');
  const styles = readRepoFile('src/styles.css');
  const sigmaText = readRepoFile('src/components/sigma/SigmaText.vue');
  const sigmaTextField = readRepoFile('src/components/sigma/SigmaTextField.vue');
  const sigmaPlayer = readRepoFile('src/components/sigma/SigmaMusicPlayer.vue');

  assert.ok(mainJs.includes("import '@fontsource-variable/inter';"));
  assert.ok(mainJs.includes("import '@fontsource-variable/noto-sans-sc';"));
  assert.match(styles, /--jello-font-ui:\s*'Inter Variable',\s*'Noto Sans SC Variable'/);
  assert.ok(!sigmaText.includes('loadSigmaAtlas'));
  assert.ok(!sigmaText.includes('<canvas'));
  assert.ok(!sigmaTextField.includes('loadSigmaAtlas'));
  assert.ok(!sigmaTextField.includes('<canvas'));
  assert.ok(!sigmaPlayer.includes('Roboto-Variable.ttf'));
  assert.ok(!sigmaPlayer.includes('SigmaLight'));
  assert.ok(!sigmaPlayer.includes('SigmaVariable'));
  assert.ok(sigmaPlayer.includes('tabular-nums'));
  assert.ok(styles.includes("font-family: 'SigmaLogo'"));
  assert.ok(styles.includes('Roboto-Variable.ttf'));
  assert.match(sigmaPlayer, /\.smp-logo\s*\{[\s\S]*?'SigmaLogo'/);
  assert.match(readRepoFile('src/views/SettingsView.vue'), /\.settings-logo\s*\{[\s\S]*?'SigmaLogo'/);
});
