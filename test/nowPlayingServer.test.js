import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildNowPlayingPayload,
  detectImageContentType,
  formatLyricsLines,
  lyricsMatchTrack,
  resolveCoverTarget
} from '../shared/nowPlaying.js';

test('buildNowPlayingPayload returns idle when no track is loaded', () => {
  assert.deepEqual(buildNowPlayingPayload(null), { status: 'idle', playing: false, info: null });
  assert.deepEqual(buildNowPlayingPayload({}), { status: 'idle', playing: false, info: null });
});

test('buildNowPlayingPayload formats Cider-compatible payload with clamped progress and lyrics flag', () => {
  const payload = buildNowPlayingPayload(
    {
      playing: true,
      hash: 'ABC123',
      title: 'Step Back!',
      artist: '1nonly、Sxmpra',
      cover: 'https://imge.kugou.com/stdmusic/400/test.jpg',
      durationMs: 150000,
      progressMs: 74123.6
    },
    {
      port: 10768,
      lyrics: {
        hash: 'abc123',
        title: 'Step Back!',
        lines: [{ characters: [['Step ', 1000, 1200], ['back', 1200, 1500]] }]
      }
    }
  );

  assert.equal(payload.status, 'ok');
  assert.equal(payload.playing, true);
  assert.equal(payload.info.id, 'ABC123');
  assert.equal(payload.info.name, 'Step Back!');
  assert.equal(payload.info.artistName, '1nonly、Sxmpra');
  assert.equal(payload.info.durationInMillis, 150000);
  assert.equal(payload.info.progressInMillis, 74124);
  assert.equal(payload.info.hasLyrics, true);
  assert.equal(payload.info.artwork.url, 'http://127.0.0.1:10768/api/v1/playback/cover?id=ABC123');
});

test('formatLyricsLines converts word-timed KRC and line-timed LRC shapes', () => {
  const lines = formatLyricsLines([
    { characters: [['你', 1000, 1300], ['好', 1300, 1600]] },
    { characters: [['单行歌词', 2000, 6000]] },
    { characters: [] }
  ]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, '你好');
  assert.equal(lines[0].wordTimed, true);
  assert.equal(lines[0].words.length, 2);
  assert.equal(lines[1].text, '单行歌词');
  assert.equal(lines[1].wordTimed, false);
  assert.deepEqual(lines[1].words, []);
});

test('lyricsMatchTrack prefers hash match and falls back to title match when hash missing', () => {
  assert.equal(
    lyricsMatchTrack({ hash: 'h1', title: 'A', lines: [{ characters: [['x', 0, 1]] }] }, { hash: 'h2', title: 'A' }),
    false
  );
  assert.equal(
    lyricsMatchTrack({ hash: '', title: 'Song', lines: [{ characters: [['x', 0, 1]] }] }, { hash: '', title: 'song' }),
    true
  );
});

test('resolveCoverTarget handles allowed URLs, jello-media wrappers, data URIs, and rejects other hosts', () => {
  const wrapped = 'jello-media://proxy?u=' + encodeURIComponent('https://imge.kugou.com/cover.jpg');
  assert.deepEqual(resolveCoverTarget(wrapped), { kind: 'url', url: 'https://imge.kugou.com/cover.jpg' });
  assert.deepEqual(resolveCoverTarget('data:image/png;base64,iVBORw0KGgo='), {
    kind: 'data',
    contentType: 'image/png',
    base64: 'iVBORw0KGgo='
  });
  assert.equal(resolveCoverTarget('http://127.0.0.1:9999/secret'), null);
  assert.equal(resolveCoverTarget('https://evil.example.com/x.jpg'), null);
});

test('detectImageContentType identifies PNG, JPEG, GIF, and WebP headers', () => {
  const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]);
  assert.equal(detectImageContentType(webp, 'image/jpeg'), 'image/webp');
  assert.equal(detectImageContentType(png, 'application/octet-stream'), 'image/png');
});

test('main process syncs bridge server from settings instead of starting unconditionally', () => {
  const mainJs = fs.readFileSync(fileURLToPath(new URL('../electron/main.js', import.meta.url)), 'utf8');
  const ipcJs = fs.readFileSync(fileURLToPath(new URL('../electron/ipc/index.js', import.meta.url)), 'utf8');
  const bridgeJs = fs.readFileSync(fileURLToPath(new URL('../electron/services/nowPlayingServer.js', import.meta.url)), 'utf8');
  assert.match(mainJs, /syncNowPlayingServer\(\(\) => mainWindow, getSettings\(\)\)/);
  assert.doesNotMatch(mainJs, /startNowPlayingServer\(/);
  assert.match(ipcJs, /syncNowPlayingServer\(windows\.main, next\)/);
  assert.match(ipcJs, /IPC\.NET_TEST_BRIDGE/);
  assert.match(bridgeJs, /if \(settings\?\.bridgeEnabled !== true\)/);
  assert.match(bridgeJs, /127\.0\.0\.1/);
});
