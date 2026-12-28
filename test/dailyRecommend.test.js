import test from 'node:test';
import assert from 'node:assert/strict';

// 与 library.test.js 相同的桥接 mock：拦截 window.jello.api.request
let handler = async () => ({});
const requests = [];
globalThis.window = {
  dispatchEvent: () => true,
  jello: {
    api: {
      request: (request) => {
        requests.push(request);
        return handler(request);
      }
    }
  }
};

const { getDailyRecommend, isVipPayloadActive } = await import('../src/services/api/library.js');

const makeSongs = (prefix, count, offset = 0) => Array.from({ length: count }, (_, i) => ({
  hash: `${prefix}${offset + i}`,
  songname: `歌曲${offset + i}`,
  author_name: '歌手',
  time_length: 200
}));

const songListPayload = (songs) => ({ status: 1, data: { song_list: songs } });

test('isVipPayloadActive recognizes main-site and concept busi_vip flags', () => {
  assert.equal(isVipPayloadActive({ status: 1, data: { is_vip: 1 } }), true);
  assert.equal(isVipPayloadActive({ status: 1, data: { vip_type: 6 } }), true);
  assert.equal(isVipPayloadActive({
    status: 1,
    data: { is_vip: 0, vip_type: 0, busi_vip: [{ product_type: 'svip', is_vip: 1, is_paid_vip: 0 }] }
  }), true);
  assert.equal(isVipPayloadActive({
    status: 1,
    data: { is_vip: 0, vip_type: 0, busi_vip: [{ product_type: 'svip', is_vip: 0 }] }
  }), false);
  assert.equal(isVipPayloadActive({ status: 1, data: null }), false);
});

test('VIP user gets real 60 songs from /everyday/recommend + /everyday/more without /top/card', async () => {
  requests.length = 0;
  handler = async (request) => {
    if (request.path === '/everyday/recommend') return songListPayload(makeSongs('R', 30));
    if (request.path === '/user/vip/detail') {
      return { status: 1, data: { is_vip: 0, busi_vip: [{ product_type: 'svip', is_vip: 1 }] } };
    }
    if (request.path === '/everyday/more') return songListPayload(makeSongs('M', 30));
    throw new Error(`unexpected ${request.path}`);
  };

  const songs = await getDailyRecommend({ checkVip: true });
  assert.equal(songs.length, 60);
  assert.equal(new Set(songs.map((song) => song.hash)).size, 60);
  assert.deepEqual(requests.map((r) => r.path), ['/everyday/recommend', '/user/vip/detail', '/everyday/more']);
});

test('VIP /everyday/more deduplicates overlaps without mixing in guess-you-like', async () => {
  requests.length = 0;
  handler = async (request) => {
    if (request.path === '/everyday/recommend') return songListPayload(makeSongs('R', 30));
    if (request.path === '/user/vip/detail') return { status: 1, data: { is_vip: 1 } };
    if (request.path === '/everyday/more') return { status: 1, data: { list: [...makeSongs('R', 2), ...makeSongs('M', 28)] } };
    throw new Error(`unexpected ${request.path}`);
  };

  const songs = await getDailyRecommend({ checkVip: true });
  assert.equal(songs.length, 58);
  assert.equal(requests.some((r) => r.path === '/top/card'), false);
});

test('regular non-VIP user gets 30 daily songs plus guess-you-like and skips /everyday/more', async () => {
  requests.length = 0;
  handler = async (request) => {
    if (request.path === '/everyday/recommend') return songListPayload(makeSongs('R', 30));
    if (request.path === '/user/vip/detail') return { status: 1, data: { is_vip: 0, vip_type: 0, busi_vip: [] } };
    if (request.path === '/top/card') return songListPayload([...makeSongs('R', 3), ...makeSongs('G', 35)]);
    throw new Error(`unexpected ${request.path}`);
  };

  const songs = await getDailyRecommend({ checkVip: true });
  assert.equal(songs.length, 60);
  assert.equal(songs.slice(0, 30).every((s) => s.hash.startsWith('R')), true);
  assert.equal(songs.slice(30).every((s) => s.hash.startsWith('G')), true);
  assert.deepEqual(requests.map((r) => r.path), ['/everyday/recommend', '/user/vip/detail', '/top/card']);
});

test('guest skips /user/vip/detail and /everyday/more and appends guess-you-like', async () => {
  requests.length = 0;
  handler = async (request) => {
    if (request.path === '/everyday/recommend') return songListPayload(makeSongs('R', 30));
    if (request.path === '/top/card') return songListPayload(makeSongs('G', 20));
    throw new Error(`unexpected ${request.path}`);
  };

  const songs = await getDailyRecommend({ checkVip: false });
  assert.equal(songs.length, 50);
  assert.deepEqual(requests.map((r) => r.path), ['/everyday/recommend', '/top/card']);
});

test('VIP falls back to guess-you-like when /everyday/more fails or returns empty', async () => {
  requests.length = 0;
  handler = async (request) => {
    if (request.path === '/everyday/recommend') return songListPayload(makeSongs('R', 30));
    if (request.path === '/user/vip/detail') return { status: 1, data: { is_vip: 1 } };
    if (request.path === '/everyday/more') throw new Error('more unavailable');
    if (request.path === '/top/card') return songListPayload(makeSongs('G', 30));
    throw new Error(`unexpected ${request.path}`);
  };

  const songs = await getDailyRecommend({ checkVip: true });
  assert.equal(songs.length, 60);
  assert.deepEqual(requests.map((r) => r.path), ['/everyday/recommend', '/user/vip/detail', '/everyday/more', '/top/card']);
});

test('uses fallbackVip when /user/vip/detail fails', async () => {
  requests.length = 0;
  handler = async (request) => {
    if (request.path === '/everyday/recommend') return songListPayload(makeSongs('R', 30));
    if (request.path === '/user/vip/detail') throw new Error('network error');
    if (request.path === '/everyday/more') return songListPayload(makeSongs('M', 30));
    throw new Error(`unexpected ${request.path}`);
  };

  const songs = await getDailyRecommend({ checkVip: true, fallbackVip: true });
  assert.equal(songs.length, 60);
  assert.deepEqual(requests.map((r) => r.path), ['/everyday/recommend', '/user/vip/detail', '/everyday/more']);
});

test('keeps base 30 songs if guess-you-like fails, and throws if /everyday/recommend fails', async () => {
  requests.length = 0;
  handler = async (request) => {
    if (request.path === '/everyday/recommend') return songListPayload(makeSongs('R', 30));
    if (request.path === '/top/card') throw new Error('guess failed');
    throw new Error(`unexpected ${request.path}`);
  };

  const songs = await getDailyRecommend({ checkVip: false });
  assert.equal(songs.length, 30);

  handler = async (request) => {
    if (request.path === '/everyday/recommend') throw new Error('daily failed');
    return { status: 1, data: { is_vip: 0 } };
  };
  await assert.rejects(() => getDailyRecommend({ checkVip: true }), /daily failed/);
});
