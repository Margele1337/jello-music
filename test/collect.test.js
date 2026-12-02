import test from 'node:test';
import assert from 'node:assert/strict';

let apiHandler = async () => ({ status: 1, data: {} });
globalThis.window = {
  jello: {
    api: {
      request: (request) => apiHandler(request)
    }
  }
};

const {
  collectSongToLiked,
  ensureLikedHashSet,
  isSongLiked,
  markSongLiked,
  removeSongFromLiked,
  resetLikedHashCache,
  subscribeLikedChange,
  toggleSongLiked
} = await import('../src/services/api/collect.js');

const LIKED_PLAYLIST = {
  listid: 42,
  name: '我喜欢',
  count: 1,
  is_def: 1
};

test('removeSongFromLiked deletes using cached fileId and updates liked state', async () => {
  resetLikedHashCache();
  const requests = [];
  apiHandler = async (request) => {
    requests.push(request);
    if (request.path === '/user/playlist') {
      return { status: 1, data: { info: [LIKED_PLAYLIST] } };
    }
    if (request.path === '/playlist/track/all/new') {
      return {
        status: 1,
        data: {
          info: [{ hash: 'ABC999', songname: '测试曲', time_length: 120, fileid: 5566 }]
        }
      };
    }
    if (request.path === '/playlist/tracks/del') {
      return { status: 1, error_code: 0 };
    }
    throw new Error(`unexpected path: ${request.path}`);
  };

  await ensureLikedHashSet({ force: true });
  assert.equal(isSongLiked({ hash: 'abc999' }), true);

  let listenerCalls = 0;
  const unsub = subscribeLikedChange(() => { listenerCalls += 1; });
  try {
    await removeSongFromLiked({ hash: 'abc999', name: '测试曲' });
    assert.equal(isSongLiked({ hash: 'ABC999' }), false);
    assert.equal(listenerCalls, 1);

    const delCall = requests.find((r) => r.path === '/playlist/tracks/del');
    assert.deepEqual(delCall?.params, { listid: 42, fileids: '5566' });
  } finally {
    unsub();
  }
});

test('removeSongFromLiked refreshes playlist to resolve missing fileId after add', async () => {
  resetLikedHashCache();
  const calls = [];
  let inRemotePlaylist = false;
  apiHandler = async (request) => {
    calls.push(request.path);
    if (request.path === '/user/playlist') {
      return { status: 1, data: { info: [LIKED_PLAYLIST] } };
    }
    if (request.path === '/playlist/tracks/add') {
      inRemotePlaylist = true;
      // 模拟添加接口未返回 fileid 的场景
      return { status: 1, error_code: 0 };
    }
    if (request.path === '/playlist/track/all/new') {
      return {
        status: 1,
        data: {
          info: inRemotePlaylist
            ? [{ hash: 'H_NEW', songname: '新歌', time_length: 180, fileid: 7788 }]
            : []
        }
      };
    }
    if (request.path === '/playlist/tracks/del') {
      inRemotePlaylist = false;
      return { status: 1, error_code: 0 };
    }
    throw new Error(`unexpected path: ${request.path}`);
  };

  const song = { hash: 'H_NEW', name: '新歌' };
  await ensureLikedHashSet({ force: true });
  assert.equal(isSongLiked(song), false);

  const first = await toggleSongLiked(song);
  assert.equal(first.liked, true);
  assert.equal(isSongLiked(song), true);

  // 再点一次红心：自动强制拉取一次歌单补齐 fileid 后删除
  const second = await toggleSongLiked(song);
  assert.equal(second.liked, false);
  assert.equal(isSongLiked(song), false);
  assert.ok(calls.includes('/playlist/tracks/add'));
  assert.ok(calls.includes('/playlist/tracks/del'));
});

test('collectSongToLiked stores returned fileId directly when provided by api', async () => {
  resetLikedHashCache();
  const calls = [];
  apiHandler = async (request) => {
    calls.push(request);
    if (request.path === '/user/playlist') {
      return { status: 1, data: { info: [LIKED_PLAYLIST] } };
    }
    if (request.path === '/playlist/tracks/add') {
      return { status: 1, data: [{ hash: 'H_FAST', fileid: 9091 }] };
    }
    if (request.path === '/playlist/tracks/del') {
      return { status: 1, error_code: 0 };
    }
    throw new Error(`unexpected path: ${request.path}`);
  };

  const song = { hash: 'H_FAST', name: '秒删测试' };
  await collectSongToLiked(song);
  assert.equal(isSongLiked(song), true);

  markSongLiked(song); // 不覆盖已取得的 fileId
  await removeSongFromLiked(song);
  assert.equal(isSongLiked(song), false);
  const delReq = calls.find((c) => c.path === '/playlist/tracks/del');
  assert.deepEqual(delReq?.params, { listid: 42, fileids: '9091' });
  assert.equal(calls.some((c) => c.path === '/playlist/track/all/new'), false);
});
