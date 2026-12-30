// 本机只读 HTTP 桥接服务（127.0.0.1:10768）：
// 给 Rise 客户端等本地外部工具提供当前播放状态、封面代理（含 WebP -> PNG 转码）
// 与逐字/逐行歌词，严格只监听回环地址、仅允许 GET，封面仅代理当前正在播放歌曲的封面 URL。
import http from 'node:http';
import { nativeImage, net } from 'electron';
import {
  DEFAULT_NOW_PLAYING_PORT,
  buildNowPlayingPayload,
  detectImageContentType,
  formatLyricsLines,
  lyricsMatchTrack,
  resolveCoverTarget
} from '../../shared/nowPlaying.js';
import { normalizeBridgePort } from '../../shared/settings.js';
import { getLastDesktopLyrics } from '../windows/desktopLyrics.js';

const MAX_COVER_BYTES = 8 * 1024 * 1024;
const COVER_FETCH_TIMEOUT_MS = 5000;
const COMPAT_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif']);

let server = null;
let activePort = null;
let lastError = '';
let serverVersion = 0;
let cachedCover = { url: '', contentType: '', data: null };

export const resolveNowPlayingPort = (configuredPort, envPort = process.env.JELLO_NOW_PLAYING_PORT) => {
  const envRaw = Number(envPort);
  if (Number.isInteger(envRaw) && envRaw > 0 && envRaw < 65536) return envRaw;
  const configured = normalizeBridgePort(configuredPort);
  if (configured !== null) return configured;
  return DEFAULT_NOW_PLAYING_PORT;
};

export const getNowPlayingStatus = () => ({
  running: !!server?.listening,
  port: activePort,
  error: lastError
});

const sendJson = (res, statusCode, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(body);
};

const readLivePlayerState = async (getMainWindow) => {
  const win = getMainWindow?.();
  if (!win || win.isDestroyed() || win.webContents.isLoading()) return null;

  const raw = await win.webContents.executeJavaScript(`
    (() => {
      try {
        const appEl = document.querySelector('#app')?.__vue_app__;
        const player = appEl?.config?.globalProperties?.$pinia?._s?.get('player');
        if (!player) return '{}';
        const song = player.currentSong || null;
        const audio = player.audio || null;
        if (!song) return '{}';
        const durationMs = Number(song.timeLength) > 0
          ? Number(song.timeLength)
          : (Number.isFinite(audio?.duration) && audio.duration > 0 ? audio.duration * 1000 : 0);
        const progressMs = Number.isFinite(audio?.currentTime) && audio.currentTime > 0
          ? audio.currentTime * 1000
          : 0;
        return JSON.stringify({
          playing: !!player.playing,
          hash: String(song.hash || ''),
          title: String(song.name || ''),
          artist: String(song.author || ''),
          cover: String(song.img || ''),
          durationMs,
          progressMs
        });
      } catch {
        return '{}';
      }
    })();
  `, true).catch(() => '{}');

  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const toJavaCompatibleImage = (buffer, rawContentType) => {
  const detected = detectImageContentType(buffer, rawContentType);
  if (COMPAT_IMAGE_TYPES.has(detected)) {
    return { contentType: detected, data: buffer };
  }
  try {
    const img = nativeImage.createFromBuffer(buffer);
    if (!img.isEmpty()) {
      const png = img.toPNG();
      if (png && png.length > 0) {
        return { contentType: 'image/png', data: png };
      }
    }
  } catch {
    /* 转码失败时原样回落 */
  }
  return { contentType: detected, data: buffer };
};

const loadCoverBytes = async (coverUrl) => {
  if (!coverUrl) return null;
  if (cachedCover.url === coverUrl && cachedCover.data) return cachedCover;

  const target = resolveCoverTarget(coverUrl);
  if (!target) return null;

  let rawBuffer;
  let headerType;

  if (target.kind === 'data') {
    rawBuffer = Buffer.from(target.base64, 'base64');
    headerType = target.contentType;
  } else {
    const upstream = await net.fetch(target.url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(COVER_FETCH_TIMEOUT_MS)
    });
    if (!upstream.ok) return null;
    headerType = upstream.headers.get('content-type') || '';
    const arrayBuffer = await upstream.arrayBuffer();
    rawBuffer = Buffer.from(arrayBuffer);
  }

  if (!rawBuffer || rawBuffer.length === 0 || rawBuffer.length > MAX_COVER_BYTES) return null;
  const converted = toJavaCompatibleImage(rawBuffer, headerType);
  cachedCover = { url: coverUrl, contentType: converted.contentType, data: converted.data };
  return cachedCover;
};

export const startNowPlayingServer = (getMainWindow, options = {}) => {
  const port = resolveNowPlayingPort(options.port);
  if (server && activePort === port && !lastError) return server;

  const previous = server;
  const previousPort = activePort;
  const version = ++serverVersion;
  lastError = '';
  if (previous) {
    server = null;
    activePort = null;
  }

  const launch = () => {
    if (version !== serverVersion) return null;
    const nextServer = http.createServer((req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, { status: 'error', error: 'method not allowed' });
        return;
      }

      let pathname;
      try {
        pathname = new URL(req.url || '/', `http://127.0.0.1:${port}`).pathname;
      } catch {
        sendJson(res, 400, { status: 'error', error: 'bad request' });
        return;
      }

      if (pathname === '/health') {
        sendJson(res, 200, { status: 'ok', app: 'jello-music', port });
        return;
      }

      if (pathname === '/api/v1/playback/now-playing') {
        readLivePlayerState(getMainWindow)
          .then((state) => {
            const payload = buildNowPlayingPayload(state, {
              port,
              lyrics: getLastDesktopLyrics()
            });
            sendJson(res, 200, payload);
          })
          .catch(() => {
            sendJson(res, 200, { status: 'idle', playing: false, info: null });
          });
        return;
      }

      if (pathname === '/api/v1/playback/lyrics') {
        readLivePlayerState(getMainWindow)
          .then((state) => {
            const lyrics = getLastDesktopLyrics();
            const matched = lyricsMatchTrack(lyrics, state);
            if (!matched) {
              sendJson(res, 200, { status: 'ok', hash: state?.hash || '', title: state?.title || '', artist: state?.artist || '', lines: [] });
              return;
            }
            sendJson(res, 200, {
              status: 'ok',
              hash: lyrics.hash || '',
              title: lyrics.title || '',
              artist: lyrics.artist || '',
              lines: formatLyricsLines(lyrics.lines)
            });
          })
          .catch(() => {
            sendJson(res, 200, { status: 'ok', hash: '', title: '', artist: '', lines: [] });
          });
        return;
      }

      if (pathname === '/api/v1/playback/cover') {
        readLivePlayerState(getMainWindow)
          .then(async (state) => {
            const cover = await loadCoverBytes(state?.cover || '');
            if (!cover) {
              res.writeHead(404, { 'cache-control': 'no-store' });
              res.end();
              return;
            }
            res.writeHead(200, {
              'content-type': cover.contentType,
              'content-length': cover.data.length,
              'cache-control': 'no-store'
            });
            res.end(cover.data);
          })
          .catch(() => {
            res.writeHead(502, { 'cache-control': 'no-store' });
            res.end();
          });
        return;
      }

      sendJson(res, 404, { status: 'error', error: 'not found' });
    });

    nextServer.on('error', (error) => {
      if (version !== serverVersion) return;
      lastError = error?.message || String(error);
      console.warn(`[now-playing] 本机桥接服务启动失败 (127.0.0.1:${port}): ${lastError}`);
      if (server === nextServer) {
        server = null;
        activePort = null;
      }
    });

    nextServer.listen(port, '127.0.0.1', () => {
      if (version !== serverVersion) {
        try { nextServer.close(); } catch { /* ignore */ }
        return;
      }
      lastError = '';
      console.info(`[now-playing] 本机桥接服务已就绪: http://127.0.0.1:${port}`);
    });

    server = nextServer;
    activePort = port;
    return server;
  };

  if (previous) {
    if (previousPort === port) {
      try {
        previous.close(() => { void launch(); });
        return null;
      } catch {
        /* fallback to immediate launch */
      }
    } else {
      try { previous.close(); } catch { /* ignore */ }
    }
  }
  return launch();
};

export const syncNowPlayingServer = (getMainWindow, settings = {}) => {
  if (settings?.bridgeEnabled !== true) {
    stopNowPlayingServer();
    return null;
  }
  return startNowPlayingServer(getMainWindow, { port: settings.bridgePort });
};

export const stopNowPlayingServer = () => {
  serverVersion += 1;
  cachedCover = { url: '', contentType: '', data: null };
  activePort = null;
  lastError = '';
  if (!server) return;
  const active = server;
  server = null;
  try {
    active.close();
  } catch {
    /* ignore */
  }
};

export const testBridgeConnection = (port) => new Promise((resolve) => {
  const validPort = normalizeBridgePort(port);
  if (validPort === null) {
    resolve({ ok: false, error: '端口无效（需为 1024–65535 的整数）' });
    return;
  }
  let settled = false;
  const finish = (result) => {
    if (settled) return;
    settled = true;
    resolve(result);
  };
  const req = http.get(
    { host: '127.0.0.1', port: validPort, path: '/health', timeout: 2000 },
    (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 4096) body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          finish({ ok: false, error: `HTTP ${res.statusCode}` });
          return;
        }
        try {
          const parsed = JSON.parse(body);
          if (parsed?.status === 'ok' && parsed?.app === 'jello-music') {
            finish({ ok: true, port: validPort });
          } else {
            finish({ ok: false, error: '端口响应不是 Jello Music 桥接服务' });
          }
        } catch {
          finish({ ok: false, error: '响应格式无效' });
        }
      });
    }
  );
  req.on('timeout', () => {
    req.destroy();
    finish({ ok: false, error: '连接超时' });
  });
  req.on('error', (error) => {
    finish({ ok: false, error: error?.message || '无法连接' });
  });
});
