import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyMediaMetadata,
  applyPlaybackState,
  buildMediaMetadata,
  buildPositionState,
  initMediaSession,
  teardownMediaSession
} from '../src/services/audio/mediaSession.js';

test('maps a song to MediaMetadata fields', () => {
  const song = { name: '晴天', author: '周杰伦', img: 'https://cdn/cover.jpg' };
  assert.deepEqual(buildMediaMetadata(song, 'https://cdn/cover.jpg'), {
    title: '晴天',
    artist: '周杰伦',
    album: '',
    artwork: [{ src: 'https://cdn/cover.jpg' }]
  });

  // 封面探测失败回退内置图；专辑名可选
  assert.deepEqual(buildMediaMetadata({ name: 'a', author: 'b', albumName: 'c' }, 'logo.png'), {
    title: 'a',
    artist: 'b',
    album: 'c',
    artwork: [{ src: 'logo.png' }]
  });

  // 空歌曲/空封面不产生 artwork 项
  assert.deepEqual(buildMediaMetadata(null, ''), { title: '', artist: '', album: '', artwork: [] });
});

test('builds a valid position state and rejects unusable values', () => {
  assert.deepEqual(
    buildPositionState({ currentTime: 12.5, duration: 200, playbackRate: 1.25 }),
    { duration: 200, position: 12.5, playbackRate: 1.25 }
  );
  // 非法倍速回退 1
  assert.deepEqual(
    buildPositionState({ currentTime: 0, duration: 100, playbackRate: 0 }),
    { duration: 100, position: 0, playbackRate: 1 }
  );
  // 时长缺失/为 0（元数据未就绪）→ null，跳过上报
  assert.equal(buildPositionState({ currentTime: 1, duration: 0 }), null);
  assert.equal(buildPositionState({ currentTime: 1, duration: NaN }), null);
  // 进度越界 → null
  assert.equal(buildPositionState({ currentTime: 101, duration: 100 }), null);
  assert.equal(buildPositionState({ currentTime: -1, duration: 100 }), null);
  assert.equal(buildPositionState(null), null);
});

test('init/teardown are safe without a mediaSession implementation', () => {
  // node 环境没有 navigator.mediaSession：不得抛异常
  assert.equal(initMediaSession({ play() {} }), false);
  teardownMediaSession();
});

test('mediaSession handles stop action, immediate metadata, and none playbackState', async () => {
  const handlers = {};
  const metadataWrites = [];
  const fakeSession = {
    playbackState: 'none',
    metadata: null,
    setActionHandler(action, fn) { handlers[action] = fn; },
    setPositionState() {}
  };
  Object.defineProperty(fakeSession, 'metadata', {
    get() { return metadataWrites.at(-1) ?? null; },
    set(v) { metadataWrites.push(v); }
  });
  const prevNav = globalThis.navigator;
  const prevMeta = globalThis.MediaMetadata;
  const prevImage = globalThis.Image;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaSession: fakeSession } });
  globalThis.MediaMetadata = class FakeMetadata { constructor(init) { Object.assign(this, init); } };
  globalThis.Image = class FakeImage {
    set src(_v) {
      setTimeout(() => this.onerror?.(), 5);
    }
  };
  try {
    let stopped = 0;
    assert.equal(initMediaSession({ pause() { stopped += 1; } }), true);
    assert.equal(typeof handlers.stop, 'function');
    handlers.stop();
    assert.equal(stopped, 1);

    applyPlaybackState(false, false);
    assert.equal(fakeSession.playbackState, 'none');
    applyPlaybackState(false, true);
    assert.equal(fakeSession.playbackState, 'paused');
    applyPlaybackState(true, true);
    assert.equal(fakeSession.playbackState, 'playing');

    const pending = applyMediaMetadata({ name: 'Song', author: 'Artist', img: 'https://cdn/slow.jpg' }, 'fallback.png');
    // 封面尚未返回前 metadata 已立即写入
    assert.equal(metadataWrites.length, 1);
    assert.equal(metadataWrites[0].title, 'Song');
    await pending;
    assert.equal(metadataWrites.length, 2);
    assert.deepEqual(metadataWrites[1].artwork, [{ src: 'fallback.png' }]);
  } finally {
    teardownMediaSession();
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    globalThis.MediaMetadata = prevMeta;
    globalThis.Image = prevImage;
  }
});

test('mediaShortcuts skips globalShortcut media keys on win32 so SMTC stays active', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../electron/services/mediaShortcuts.js', import.meta.url)), 'utf8');
  assert.match(source, /platform !== 'win32'/);
  assert.match(source, /if \(!shouldRegisterGlobalMediaKeys\(platform\)\) return;/);
});
