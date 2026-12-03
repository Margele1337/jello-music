import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ensureForegroundFullscreenWatcher,
  stopForegroundFullscreenWatcher,
  watchForegroundFullscreen
} from '../electron/services/fullscreenWatcher.js';

const readRepoFile = (relPath) => fs.readFileSync(
  fileURLToPath(new URL(`../${relPath}`, import.meta.url)),
  'utf8'
);

test('fullscreenWatcher cleans up polling cleanly when listeners unsubscribe or stop', async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const activeTimers = new Set();
  let nextId = 1;

  globalThis.setInterval = (fn) => {
    const id = nextId++;
    activeTimers.add(id);
    return { id, fn };
  };
  globalThis.clearInterval = (handle) => {
    if (handle && handle.id) activeTimers.delete(handle.id);
  };

  try {
    const stop1 = watchForegroundFullscreen(() => {});
    const stop2 = watchForegroundFullscreen(() => {});
    // 等待异步 win32 加载完成（如果当前是 win32 且启动了轮询）
    await new Promise((resolve) => setTimeout(resolve, 30));

    // 第一个退订不应提前停表，最后一个退订必须清空轮询句柄
    stop1();
    stop2();
    assert.equal(activeTimers.size, 0);

    // ensureForegroundFullscreenWatcher 幂等且 stopForegroundFullscreenWatcher 可清空
    ensureForegroundFullscreenWatcher();
    ensureForegroundFullscreenWatcher();
    await new Promise((resolve) => setTimeout(resolve, 30));
    stopForegroundFullscreenWatcher();
    assert.equal(activeTimers.size, 0);
  } finally {
    stopForegroundFullscreenWatcher();
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

test('main.js stops fullscreen watcher during before-quit cleanup', () => {
  const source = readRepoFile('electron/main.js');
  assert.match(source, /stopForegroundFullscreenWatcher\(\);/);
});

test('sidecar guards stale retry child exit handlers and stop window races', () => {
  const source = readRepoFile('electron/services/sidecar.js');
  assert.match(source, /if \(child !== proc\) return;/);
  assert.match(source, /if \(intentionalStop\) throw new Error\('sidecar is stopped'\)/);
  assert.match(source, /if \(restarting\)/);
  assert.match(source, /if \(intentionalStop\) return '';/);
});

test('logSink rotates during runtime writes and exits cleanly on uncaughtException', () => {
  const source = readRepoFile('electron/services/logSink.js');
  // drain 与 flushLogs 均在写入前执行 rotateIfNeeded
  const drainSection = source.slice(source.indexOf('const drain ='), source.indexOf('const scheduleFlush ='));
  assert.match(drainSection, /rotateIfNeeded\(\)/);
  const flushSection = source.slice(source.indexOf('export const flushLogs ='));
  assert.match(flushSection, /rotateIfNeeded\(\)/);
  // uncaughtException 不再静默吞掉错误并继续存活
  assert.match(source, /if \(fatalHandling\) return;/);
  assert.match(source, /app\.exit\(1\);/);
});

test('desktopLyrics debounces bounds persistence and unifies 800px minimum width', () => {
  const source = readRepoFile('electron/windows/desktopLyrics.js');
  assert.doesNotMatch(source, /Math\.max\(600,/);
  assert.match(source, /Math\.max\(800,/);
  assert.match(source, /lyricsWindow\.on\('move', schedulePersistBounds\)/);
  assert.match(source, /lyricsWindow\.on\('resize', schedulePersistBounds\)/);
  assert.match(source, /if \(persistBoundsTimer\) persistBoundsNow\(\);/);
});

test('tray menu validates sender on all IPC channels and avoids rebuilding cover on tick', () => {
  const service = readRepoFile('electron/services/customTrayMenu.js');
  assert.match(service, /ipcMain\.on\('tray-menu:ready', \(event\) => \{\s*if \(!isMenuSender\(event\)\) return;/);
  assert.match(service, /ipcMain\.on\('tray-menu:hide', \(event\) => \{\s*if \(!isMenuSender\(event\)\) return;/);

  const view = readRepoFile('electron/view/tray-menu.js');
  assert.match(view, /const renderProgress = \(song\) =>/);
  assert.match(view, /renderProgress\(song\);/);
  assert.match(view, /coverEl\.dataset\.cover !== nextKey/);

  const html = readRepoFile('electron/view/tray-menu.html');
  assert.doesNotMatch(html, /#FF69B4/i);
  assert.match(html, /justify-content:\s*center;/);
  assert.match(html, /gap:\s*22px;/);
});

test('apiProxy device registration sets timeout, checks response.ok, and guards concurrent baseUrl', () => {
  const source = readRepoFile('electron/services/apiProxy.js');
  assert.match(source, /while \(deviceReadyPromise\)/);
  assert.match(source, /AbortSignal\.timeout\(API_TIMEOUT_MS\)/);
  assert.match(source, /if \(!response\.ok\)/);
});

test('mediaProxy handles null-body responses without calling getReader', () => {
  const source = readRepoFile('electron/services/mediaProxy.js');
  assert.match(source, /upstream\.status === 204 \|\| upstream\.status === 205 \|\| upstream\.status === 304/);
  assert.match(source, /if \(isNullBodyStatus \|\| !upstream\.body\)/);
});

test('App.vue avoids duplicate desktop lyrics fetch at startup and spectrum tap sync uses playbackRate', () => {
  const appVue = readRepoFile('src/App.vue');
  const matches = appVue.match(/void loadDesktopLyrics\(\)/g) || [];
  assert.equal(matches.length, 2, '仅 watcher（含 immediate）与切歌监听会拉取桌面歌词，不再在 onMounted 重复调');

  const spectrum = readRepoFile('src/services/audio/spectrum.js');
  assert.doesNotMatch(spectrum, /syncLookahead\(audio\.currentTime,\s*(?:true|false|currentPlaying\(\)),\s*1[\s,)]/);
});
