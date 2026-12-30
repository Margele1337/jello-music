import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUALITY_VALUES,
  SETTING_DEFAULTS,
  nextLowerQuality,
  normalizeBridgePort,
  qualityLabel,
  sanitizeSettings
} from '../shared/settings.js';

test('setting defaults are frozen and complete', () => {
  assert.equal(Object.isFrozen(SETTING_DEFAULTS), true);
  assert.equal(SETTING_DEFAULTS.quality, '320');
  assert.equal(SETTING_DEFAULTS.dataSource, 'concept');
});

test('sanitize keeps known keys and drops unknown ones', () => {
  const next = sanitizeSettings({
    quality: 'flac',
    dataSource: 'official',
    unknown: 'drop',
    minimizeToTray: true
  });
  assert.deepEqual(next, {
    quality: 'flac',
    dataSource: 'official',
    minimizeToTray: true
  });
});

test('sanitize clamps volume and rejects wrong types', () => {
  assert.deepEqual(sanitizeSettings({ volume: 2 }), { volume: 1 });
  assert.deepEqual(sanitizeSettings({ volume: -1 }), { volume: 0 });
  assert.deepEqual(sanitizeSettings({ volume: 'loud' }), {});
  assert.deepEqual(sanitizeSettings({ masterVolume: 1.5 }), { masterVolume: 1 });
  assert.deepEqual(sanitizeSettings({ masterVolume: -0.1 }), { masterVolume: 0 });
  assert.deepEqual(sanitizeSettings({ masterVolume: 'loud' }), {});
  assert.deepEqual(sanitizeSettings({ minimizeToTray: 'yes' }), {});
  assert.deepEqual(sanitizeSettings({ desktopLyrics: 'yes' }), {});
  assert.deepEqual(sanitizeSettings({ desktopLyrics: true }), { desktopLyrics: true });
  assert.deepEqual(sanitizeSettings({ spectrum: 'yes' }), {});
  assert.deepEqual(sanitizeSettings({ spectrum: true }), { spectrum: true });
  assert.deepEqual(sanitizeSettings(null), {});
  assert.deepEqual(sanitizeSettings([]), {});
});

test('sanitize rejects unknown quality and data source values', () => {
  assert.deepEqual(sanitizeSettings({ quality: 'hires' }), {});
  assert.deepEqual(sanitizeSettings({ dataSource: 'other' }), {});
  assert.deepEqual(sanitizeSettings({ spectrumPreset: 'retro' }), {});
  assert.deepEqual(sanitizeSettings({ quality: 'flac', dataSource: 'official' }), {
    quality: 'flac',
    dataSource: 'official'
  });
  assert.deepEqual(sanitizeSettings({ quality: 'high' }), { quality: 'high' });
  assert.deepEqual(sanitizeSettings({ spectrumPreset: 'original' }), { spectrumPreset: 'legacy' });
  assert.deepEqual(sanitizeSettings({ spectrumPreset: 'legacy' }), { spectrumPreset: 'legacy' });
  // 历史存档里的 wide/original 均迁移到 legacy
  assert.deepEqual(sanitizeSettings({ spectrumPreset: 'wide' }), { spectrumPreset: 'legacy' });
  // 预设样式仅保留 legacy
  assert.equal(SETTING_DEFAULTS.spectrumPreset, 'legacy');
  // 歌曲信息透明度：夹在 [0.1, 1]，非法值丢弃
  assert.deepEqual(sanitizeSettings({ spectrumInfoOpacity: 0.4 }), { spectrumInfoOpacity: 0.4 });
  assert.deepEqual(sanitizeSettings({ spectrumInfoOpacity: 5 }), { spectrumInfoOpacity: 1 });
  assert.deepEqual(sanitizeSettings({ spectrumInfoOpacity: -1 }), { spectrumInfoOpacity: 0.1 });
  assert.deepEqual(sanitizeSettings({ spectrumInfoOpacity: 'x' }), {});
  assert.equal(SETTING_DEFAULTS.spectrumInfoOpacity, 1);
  // 旧「整窗透明度」键迁移为信息卡透明度；新旧同给时新键优先
  assert.deepEqual(sanitizeSettings({ spectrumOpacity: 0.4 }), { spectrumInfoOpacity: 0.4 });
  assert.deepEqual(sanitizeSettings({ spectrumOpacity: 5 }), { spectrumInfoOpacity: 1 });
  assert.deepEqual(
    sanitizeSettings({ spectrumOpacity: 0.4, spectrumInfoOpacity: 0.8 }),
    { spectrumInfoOpacity: 0.8 }
  );
  // 条形层透明度：同区间
  assert.deepEqual(sanitizeSettings({ spectrumBarOpacity: 0.6 }), { spectrumBarOpacity: 0.6 });
  assert.deepEqual(sanitizeSettings({ spectrumBarOpacity: 9 }), { spectrumBarOpacity: 1 });
  assert.deepEqual(sanitizeSettings({ spectrumBarOpacity: 0 }), { spectrumBarOpacity: 0.1 });
  // 鼠标靠近透明：布尔白名单，非布尔丢弃
  assert.deepEqual(sanitizeSettings({ spectrumMouseFade: false }), { spectrumMouseFade: false });
  assert.deepEqual(sanitizeSettings({ spectrumMouseFade: 'yes' }), {});
  assert.equal(SETTING_DEFAULTS.spectrumMouseFade, true);
  // 渐隐圈半径：夹在 [80, 600] 并取整
  assert.deepEqual(sanitizeSettings({ spectrumMouseFadeRadius: 320 }), { spectrumMouseFadeRadius: 320 });
  assert.deepEqual(sanitizeSettings({ spectrumMouseFadeRadius: 10 }), { spectrumMouseFadeRadius: 80 });
  assert.deepEqual(sanitizeSettings({ spectrumMouseFadeRadius: 9999 }), { spectrumMouseFadeRadius: 600 });
  assert.deepEqual(sanitizeSettings({ spectrumMouseFadeRadius: 'x' }), {});
  assert.equal(SETTING_DEFAULTS.spectrumMouseFadeRadius, 260);
  // 攒批推进间隔：夹在 [0, 1000] 并取整，默认 250ms
  assert.deepEqual(sanitizeSettings({ spectrumBurstMs: 120.4 }), { spectrumBurstMs: 120 });
  assert.deepEqual(sanitizeSettings({ spectrumBurstMs: -5 }), { spectrumBurstMs: 0 });
  assert.deepEqual(sanitizeSettings({ spectrumBurstMs: 5000 }), { spectrumBurstMs: 1000 });
  assert.deepEqual(sanitizeSettings({ spectrumBurstMs: 'x' }), {});
  assert.equal(SETTING_DEFAULTS.spectrumBurstMs, 250);
});

test('quality ladder covers all seven tiers from low to high', () => {
  assert.deepEqual([...QUALITY_VALUES], [
    '128', '320', 'flac', 'high', 'viper_atmos', 'viper_clear', 'viper_tape'
  ]);
  assert.equal(SETTING_DEFAULTS.quality, '320');
});

test('sanitize accepts the three viper tiers and rejects lookalikes', () => {
  for (const quality of ['viper_atmos', 'viper_clear', 'viper_tape']) {
    assert.deepEqual(sanitizeSettings({ quality }), { quality });
  }
  assert.deepEqual(sanitizeSettings({ quality: 'viper' }), {});
  assert.deepEqual(sanitizeSettings({ quality: 'VIPER_TAPE' }), {});
});

test('nextLowerQuality walks one step down the ladder', () => {
  assert.equal(nextLowerQuality('viper_tape'), 'viper_clear');
  assert.equal(nextLowerQuality('viper_atmos'), 'high');
  assert.equal(nextLowerQuality('320'), '128');
  assert.equal(nextLowerQuality('128'), '');
  assert.equal(nextLowerQuality(''), '');
});

test('qualityLabel maps tiers to Chinese labels', () => {
  assert.equal(qualityLabel('128'), '标准');
  assert.equal(qualityLabel('high'), 'Hi-Res');
  assert.equal(qualityLabel('viper_atmos'), '全景声');
  assert.equal(qualityLabel('viper_clear'), '超清');
  assert.equal(qualityLabel('viper_tape'), '母带');
  assert.equal(qualityLabel('bogus'), '');
});

test('sanitize validates new audio/system settings', () => {
  assert.deepEqual(sanitizeSettings({ playbackRate: 1.25 }), { playbackRate: 1.25 });
  assert.deepEqual(sanitizeSettings({ playbackRate: 1.1 }), {});
  assert.deepEqual(sanitizeSettings({ loudnessNormalization: true }), { loudnessNormalization: true });
  assert.deepEqual(sanitizeSettings({ loudnessNormalization: 'yes' }), {});
  assert.deepEqual(sanitizeSettings({ autoStart: true, preventAppSuspension: true }), {
    autoStart: true,
    preventAppSuspension: true
  });
  assert.deepEqual(sanitizeSettings({ audioOutputDevice: 'abc:123-def_4.5' }), {
    audioOutputDevice: 'abc:123-def_4.5'
  });
  assert.deepEqual(sanitizeSettings({ audioOutputDevice: 'bad id with spaces' }), {});
  assert.deepEqual(sanitizeSettings({ audioOutputDevice: 'x'.repeat(129) }), {});
  assert.deepEqual(sanitizeSettings({ desktopLyricsFont: 'Noto Sans SC' }), {
    desktopLyricsFont: 'Noto Sans SC'
  });
});

test('bridge port settings default off and validate integer port range 1024-65535', () => {
  assert.equal(SETTING_DEFAULTS.bridgeEnabled, false);
  assert.equal(SETTING_DEFAULTS.bridgePort, 10768);
  assert.equal(normalizeBridgePort(10768), 10768);
  assert.equal(normalizeBridgePort('23456'), 23456);
  assert.equal(normalizeBridgePort(1023), null);
  assert.equal(normalizeBridgePort(65536), null);
  assert.equal(normalizeBridgePort(10768.5), null);
  assert.equal(normalizeBridgePort('abc'), null);
  assert.equal(normalizeBridgePort(''), null);
  assert.deepEqual(sanitizeSettings({ bridgeEnabled: true, bridgePort: '18888' }), {
    bridgeEnabled: true,
    bridgePort: 18888
  });
  assert.deepEqual(sanitizeSettings({ bridgeEnabled: 'yes', bridgePort: 80 }), {});
});
