import { apiRequest } from './client.js';
import { getUserPlaylists, getPlaylistTracks } from './library.js';

const LIKED_NAMES = ['我喜欢', '我喜欢的音乐', '我的喜欢'];

const hashKey = (songOrHash) => String(
  typeof songOrHash === 'string' ? songOrHash : (songOrHash?.hash || '')
).trim().toLowerCase();

const extractAddedFileId = (payload, song) => {
  const list = Array.isArray(payload?.data)
    ? payload.data
    : (Array.isArray(payload?.data?.info) ? payload.data.info : null);
  if (list) {
    const target = hashKey(song);
    const matched = list.find((item) => !target || hashKey(item?.hash) === target) || list[0];
    const num = Number(matched?.fileid ?? matched?.file_id);
    return Number.isFinite(num) && num > 0 ? num : null;
  }
  const num = Number(payload?.data?.fileid ?? payload?.data?.file_id ?? payload?.fileid);
  return Number.isFinite(num) && num > 0 ? num : null;
};

export const findLikedPlaylist = async () => {
  const playlists = await getUserPlaylists();
  return playlists.find((playlist) => LIKED_NAMES.includes(String(playlist.name).trim()))
    || playlists.find((playlist) => playlist.isDefault && String(playlist.name).trim() !== '默认收藏')
    || null;
};

// 收藏到歌单：接口格式为 name|hash（名字去掉逗号后转义）
export const addSongToPlaylist = async (playlist, song) => {
  if (!playlist?.listId) throw new Error('该歌单不支持添加歌曲');
  if (!song?.hash || !song?.name) throw new Error('没有正在播放的歌曲');
  const data = `${encodeURIComponent(String(song.name).replace(/,/g, ''))}|${song.hash}`;
  const payload = await apiRequest({
    method: 'GET',
    path: '/playlist/tracks/add',
    params: { listid: playlist.listId, data }
  });
  if (payload?.error_code && payload.error_code !== 0) {
    throw new Error(payload.error_msg || payload.error || '收藏失败');
  }
  return payload;
};

export const removeSongFromPlaylist = async (playlist, fileIds) => {
  if (!playlist?.listId) throw new Error('该歌单不支持移除歌曲');
  const ids = (Array.isArray(fileIds) ? fileIds : [fileIds])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0);
  if (!ids.length) throw new Error('缺少要移除的歌曲标识');
  const payload = await apiRequest({
    method: 'GET',
    path: '/playlist/tracks/del',
    params: { listid: playlist.listId, fileids: ids.join(',') }
  });
  if ((payload?.error_code && payload.error_code !== 0)
    || (payload?.status !== undefined && payload.status !== 1 && payload.status !== 200)) {
    throw new Error(payload.error_msg || payload.error || '取消收藏失败');
  }
  return payload;
};

export const collectSongToLiked = async (song) => {
  const liked = await findLikedPlaylist();
  if (!liked) throw new Error('没有找到"我喜欢"歌单');
  const payload = await addSongToPlaylist(liked, song);
  markSongLiked(song, extractAddedFileId(payload, song));
  return payload;
};

// 「我喜欢」歌曲 hash 集合与 fileId 映射：心形图标状态与取消收藏共用。
// 缓存 60s（分页拉满），收藏/取消成功后即时更新。
let likedHashSet = null;
let likedFileIds = new Map();
let likedHashSetAt = 0;
let likedHashSetLoading = null;
let likedCacheEpoch = 0;
const LIKED_HASH_TTL_MS = 60000;
const likedListeners = new Set();

const notifyLikedChange = () => {
  for (const listener of likedListeners) {
    try { listener(); } catch { /* ignore */ }
  }
};

export const subscribeLikedChange = (listener) => {
  if (typeof listener !== 'function') return () => {};
  likedListeners.add(listener);
  return () => likedListeners.delete(listener);
};

export const resetLikedHashCache = () => {
  likedCacheEpoch += 1;
  likedHashSet = null;
  likedFileIds = new Map();
  likedHashSetAt = 0;
  likedHashSetLoading = null;
  notifyLikedChange();
};

export const ensureLikedHashSet = async ({ force = false } = {}) => {
  if (likedHashSet && !force && Date.now() - likedHashSetAt < LIKED_HASH_TTL_MS) return likedHashSet;
  if (likedHashSetLoading && !force) return likedHashSetLoading;
  const epoch = likedCacheEpoch;
  const loader = (async () => {
    try {
      const liked = await findLikedPlaylist();
      const hashes = new Set();
      const fileIds = new Map();
      if (liked) {
        // 分页拉满：我喜欢歌单可能超过单页 300 首
        for (let page = 1; page <= 10; page += 1) {
          const tracks = await getPlaylistTracks(liked, { page, pagesize: 300 });
          for (const track of tracks) {
            const key = hashKey(track);
            if (!key) continue;
            hashes.add(key);
            if (track.fileId != null) fileIds.set(key, track.fileId);
          }
          if (tracks.length < 300) break;
        }
      }
      if (epoch !== likedCacheEpoch) return null;
      likedHashSet = hashes;
      likedFileIds = fileIds;
      likedHashSetAt = Date.now();
    } catch {
      // 失败不落缓存：下次切歌重试（心形保持灰）
    } finally {
      if (epoch === likedCacheEpoch && likedHashSetLoading === loader) {
        likedHashSetLoading = null;
      }
    }
    return likedHashSet;
  })();
  likedHashSetLoading = loader;
  return loader;
};

export const isSongLiked = (song) => {
  const key = hashKey(song);
  return !!(key && likedHashSet?.has(key));
};

export const markSongLiked = (song, fileId = null) => {
  const key = hashKey(song);
  if (!key) return;
  if (!likedHashSet) likedHashSet = new Set();
  likedHashSet.add(key);
  if (fileId != null) likedFileIds.set(key, fileId);
  else if (!likedFileIds.has(key)) likedFileIds.set(key, null);
  likedHashSetAt = Date.now();
  notifyLikedChange();
};

export const unmarkSongLiked = (song) => {
  const key = hashKey(song);
  if (!key) return;
  likedHashSet?.delete(key);
  likedFileIds.delete(key);
  likedHashSetAt = Date.now();
  notifyLikedChange();
};

export const removeSongFromLiked = async (song) => {
  if (!song?.hash) throw new Error('没有正在播放的歌曲');
  const liked = await findLikedPlaylist();
  if (!liked) throw new Error('没有找到"我喜欢"歌单');
  if (!liked.listId) throw new Error('该歌单不支持取消收藏');

  const key = hashKey(song);
  let fileId = likedFileIds.get(key) ?? null;
  if (fileId == null) {
    await ensureLikedHashSet({ force: true });
    fileId = likedFileIds.get(key) ?? null;
  }
  if (fileId == null) {
    if (!isSongLiked(song)) {
      unmarkSongLiked(song);
      return null;
    }
    throw new Error('未能获取歌曲在「我喜欢」中的标识，无法取消收藏');
  }
  const payload = await removeSongFromPlaylist(liked, fileId);
  unmarkSongLiked(song);
  return payload;
};

export const toggleSongLiked = async (song) => {
  if (!song?.hash) throw new Error('没有正在播放的歌曲');
  await ensureLikedHashSet();
  if (isSongLiked(song)) {
    await removeSongFromLiked(song);
    return { liked: false };
  }
  await collectSongToLiked(song);
  return { liked: true };
};
