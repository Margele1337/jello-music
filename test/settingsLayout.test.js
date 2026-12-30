import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const readRepoFile = (relPath) => fs.readFileSync(
  fileURLToPath(new URL(`../${relPath}`, import.meta.url)),
  'utf8'
);

test('SettingsView adopts Sigma 250px left nav + 550px right panel while keeping 94px player strip interactive', () => {
  const settings = readRepoFile('src/views/SettingsView.vue');
  assert.match(settings, /class="settings-left-header"/);
  assert.match(settings, /class="settings-nav"/);
  assert.match(settings, /class="settings-right-pane"/);
  assert.match(settings, /width:\s*800px;\s*height:\s*506px;/);
  assert.match(settings, /pointer-events:\s*none;/);
  assert.match(settings, /width:\s*250px;[\s\S]*?height:\s*344px;/);
  assert.match(settings, /left:\s*250px;\s*top:\s*0;\s*width:\s*550px;\s*height:\s*506px;/);
  assert.match(settings, /class="sigma-flat-slider"/);
  assert.doesNotMatch(settings, /class="settings-chips"/);
  const styleWithoutComments = settings.slice(settings.indexOf('<style scoped>')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(styleWithoutComments, /#FF69B4/i);
});

test('SigmaMusicPlayer preserves bottom bar, cover, and spectrum toggle while hiding main lists in settingsMode', () => {
  const player = readRepoFile('src/components/sigma/SigmaMusicPlayer.vue');
  assert.match(player, /settingsMode:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/);
  assert.match(player, /class="smp-logo"\s*:class="\{\s*'smp-layer-hidden':\s*settingsMode\s*\}"/);
  assert.match(player, /<SigmaPlaylistPanel[\s\S]*?'smp-layer-hidden':\s*settingsMode/);
  assert.match(player, /<SigmaSearchBox[\s\S]*?'smp-layer-hidden':\s*settingsMode/);

  const sigmaView = readRepoFile('src/views/SigmaView.vue');
  assert.match(sigmaView, /:settings-mode="isSettingsMode"/);

  const appVue = readRepoFile('src/App.vue');
  assert.match(appVue, /app-overlay-settings/);
  assert.match(appVue, /settings-fade-enter-active/);

  const queueList = readRepoFile('src/components/sigma/SigmaQueueList.vue');
  assert.match(queueList, /<teleport to="body">/);
});

test('Spectrum settings remove 预设样式 and organize items into clear subgroups', () => {
  const sections = readRepoFile('src/config/settingSections.js');
  assert.doesNotMatch(sections, /key:\s*'spectrumPreset'/);
  assert.doesNotMatch(sections, /预设样式/);
  assert.match(sections, /group:\s*'窗口与交互'/);
  assert.match(sections, /group:\s*'条形与节奏'/);
  assert.match(sections, /group:\s*'歌曲信息卡'/);
});

test('System settings expose bridge toggle and conditional port field', () => {
  const sections = readRepoFile('src/config/settingSections.js');
  assert.match(sections, /key:\s*'bridgeEnabled'/);
  assert.match(sections, /key:\s*'bridgePort'/);
  assert.match(sections, /visible:\s*\(\)\s*=>\s*!!settings\.bridgeEnabled/);
});
