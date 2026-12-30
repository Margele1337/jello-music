// 纯函数：构造本机 now-playing HTTP 桥接接口的 JSON 载荷（无 Electron 依赖，可在 node --test 直接验证）。
import { MEDIA_SCHEME, validateMediaTarget } from './mediaScheme.js';

export const DEFAULT_NOW_PLAYING_PORT = 10768;

const finiteNonNegative = (value) => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
};

export const buildTrackId = (song) => {
  const hash = typeof song?.hash === 'string' ? song.hash.trim() : '';
  if (hash) return hash;
  const title = typeof song?.title === 'string' ? song.title.trim() : '';
  const artist = typeof song?.artist === 'string' ? song.artist.trim() : '';
  return title || artist ? `${title}|${artist}` : '';
};

export const lyricsMatchTrack = (lyrics, track) => {
  if (!lyrics || !Array.isArray(lyrics.lines) || lyrics.lines.length === 0) return false;
  if (!track) return false;
  const lyricHash = typeof lyrics.hash === 'string' ? lyrics.hash.trim() : '';
  const trackHash = typeof track.hash === 'string' ? track.hash.trim() : '';
  if (lyricHash && trackHash) {
    return lyricHash.toLowerCase() === trackHash.toLowerCase();
  }
  const lyricTitle = typeof lyrics.title === 'string' ? lyrics.title.trim().toLowerCase() : '';
  const trackTitle = typeof track.title === 'string' ? track.title.trim().toLowerCase() : '';
  return Boolean(lyricTitle && trackTitle && lyricTitle === trackTitle);
};

export const formatLyricsLines = (rawLines) => {
  if (!Array.isArray(rawLines) || rawLines.length === 0) return [];
  const formatted = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const chars = Array.isArray(line?.characters) ? line.characters : [];
    if (chars.length === 0) continue;

    let text = '';
    const words = [];
    let lineStart = null;
    let lineEnd = 0;

    for (const entry of chars) {
      if (!Array.isArray(entry)) continue;
      const chunk = typeof entry[0] === 'string' ? entry[0] : String(entry[0] ?? '');
      if (!chunk) continue;
      const start = Math.max(0, Math.round(Number(entry[1]) || 0));
      const end = Math.max(start, Math.round(Number(entry[2]) || start));
      if (lineStart === null) lineStart = start;
      lineEnd = Math.max(lineEnd, end);
      text += chunk;
      words.push({ text: chunk, startTime: start, endTime: end });
    }

    const trimmed = text.trim();
    if (!trimmed || lineStart === null) continue;
    formatted.push({
      startTime: lineStart,
      endTime: Math.max(lineStart, lineEnd),
      text: trimmed,
      wordTimed: words.length > 1,
      words: words.length > 1 ? words : []
    });
  }
  formatted.sort((a, b) => a.startTime - b.startTime);
  return formatted;
};

export const buildNowPlayingPayload = (state, options = {}) => {
  const port = Number.isInteger(options.port) && options.port > 0 ? options.port : DEFAULT_NOW_PLAYING_PORT;
  const lyrics = options.lyrics || null;
  const title = typeof state?.title === 'string' ? state.title.trim() : '';
  const artist = typeof state?.artist === 'string' ? state.artist.trim() : '';
  const hash = typeof state?.hash === 'string' ? state.hash.trim() : '';
  const cover = typeof state?.cover === 'string' ? state.cover.trim() : '';

  if (!title && !artist && !hash) {
    return { status: 'idle', playing: false, info: null };
  }

  const id = buildTrackId({ hash, title, artist });
  const durationMs = Math.round(finiteNonNegative(state?.durationMs));
  const rawProgressMs = Math.round(finiteNonNegative(state?.progressMs));
  const progressMs = durationMs > 0 ? Math.min(rawProgressMs, durationMs) : rawProgressMs;
  const remainingSec = durationMs > 0 ? Math.max(0, (durationMs - progressMs) / 1000) : 0;
  const hasLyrics = lyricsMatchTrack(lyrics, { hash, title, artist });
  const artworkUrl = cover
    ? `http://127.0.0.1:${port}/api/v1/playback/cover?id=${encodeURIComponent(id)}`
    : '';

  return {
    status: 'ok',
    playing: state?.playing === true,
    info: {
      id,
      name: title || 'Jello Music',
      artistName: artist,
      durationInMillis: durationMs,
      progressInMillis: progressMs,
      remainingTime: remainingSec,
      artwork: { url: artworkUrl },
      hasLyrics
    }
  };
};

export const resolveCoverTarget = (rawCover) => {
  const trimmed = typeof rawCover === 'string' ? rawCover.trim() : '';
  if (!trimmed) return null;

  if (trimmed.startsWith('data:image/')) {
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
    if (!match) return null;
    return { kind: 'data', contentType: match[1].toLowerCase(), base64: match[2] };
  }

  let candidate = trimmed;
  if (trimmed.toLowerCase().startsWith(`${MEDIA_SCHEME}://`)) {
    try {
      const wrapped = new URL(trimmed).searchParams.get('u');
      if (!wrapped) return null;
      candidate = wrapped;
    } catch {
      return null;
    }
  }

  try {
    const validated = validateMediaTarget(candidate);
    return { kind: 'url', url: validated.toString() };
  } catch {
    return null;
  }
};

export const detectImageContentType = (buffer, headerType = '') => {
  const normalized = String(headerType || '').split(';')[0].trim().toLowerCase();
  if (buffer && buffer.length >= 12) {
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
      return 'image/png';
    }
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
      return 'image/jpeg';
    }
    if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
      return 'image/gif';
    }
    if (
      buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
      && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  return normalized.startsWith('image/') ? normalized : 'application/octet-stream';
};
