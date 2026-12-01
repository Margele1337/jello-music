import { defineStore } from 'pinia';
import { nextLowerQuality, qualityLabel as qualityLabelText, QUALITY_VALUES } from '../../shared/settings.js';
import { useSettingsStore } from './settings.js';
import { getSongUrl } from '../services/api/library.js';
import {
  applyLoudnessData,
  applyOutputVolume,
  consumePreparedMedia,
  ensureAudioGraph,
  getAudioGraphDiagnostics,
  prepareSelfDecode,
  prefetchSelfDecode,
  setAudioOutputDevice,
  setLoudnessEnabled,
  startDecodeAnalysis,
  stopDecodeAnalysis,
  syncLookahead
} from '../services/audio/spectrum.js';

let audio = null;
let boundStore = null;
let loadToken = 0;
let persistTimer = null;
let autoAdvanceTimer = null;
// 降级重取期间屏蔽旧的 audio error 事件，避免降级循环自我触发
let recovering = false;
let cancelPendingSeek = null;
// 播放状态持久化：播放中每 5 秒落盘一次 + 暂停/换歌/退出时立即落盘
let playbackPersistTimer = null;
let unloadHooksBound = false;
// 启动恢复用的一次性定位（hash 匹配才生效，消费后即清空）
let pendingRestoreSeek = null;

const MAX_QUALITY_RETRIES = 2;
const MAX_CONSECUTIVE_FAILURES = 5;
const PLAYBACK_PERSIST_INTERVAL_MS = 5000;

const clampPercent = (value) => Math.max(0, Math.min(100, Math.round(Number(value) || 0)));

// 只送播放所需的最小字段集，主进程还会再消毒/截断一次
const slimSong = (song) => ({
  hash: song?.hash || '',
  name: song?.name || '',
  author: song?.author || '',
  img: song?.img || '',
  timeLength: song?.timeLength || 0,
  albumId: song?.albumId || '',
  albumAudioId: song?.albumAudioId || ''
});

const persistPlaybackState = (store) => {
  if (!store) return;
  try {
    // loading 中换歌尚未完成，元素进度还是上一首的：此时按 0 记录
    const position = store.loading ? 0 : Number(audio?.currentTime) || 0;
    window.jello?.playbackState?.save?.({
      queue: store.queue.map(slimSong),
      index: store.index,
      mode: store.mode,
      progress: Math.max(0, position)
    });
  } catch {
    /* 持久化失败不影响播放 */
  }
};

const stopPlaybackPersistLoop = () => {
  if (playbackPersistTimer) {
    clearInterval(playbackPersistTimer);
    playbackPersistTimer = null;
  }
};

const startPlaybackPersistLoop = () => {
  stopPlaybackPersistLoop();
  playbackPersistTimer = setInterval(() => {
    if (boundStore?.playing) persistPlaybackState(boundStore);
  }, PLAYBACK_PERSIST_INTERVAL_MS);
  // node --test 环境下不挂住进程退出
  playbackPersistTimer?.unref?.();
};

const bindUnloadPersistHooks = () => {
  if (unloadHooksBound) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  unloadHooksBound = true;
  window.addEventListener('beforeunload', () => persistPlaybackState(boundStore));
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    // 最小化到托盘/切后台不一定触发 beforeunload，隐藏时也补一次
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') persistPlaybackState(boundStore);
    });
  }
};

// 恢复的定位只在「加载的正是保存那首」时生效；无论是否命中都只消费一次
const consumeRestoreSeek = (song) => {
  if (!pendingRestoreSeek) return 0;
  const seconds = pendingRestoreSeek.hash === song?.hash ? pendingRestoreSeek.seconds : 0;
  pendingRestoreSeek = null;
  return seconds > 0 ? seconds : 0;
};

const playbackErrorText = (error) => {
  if (error?.name === 'NotSupportedError') return '该音源格式不受支持';
  if (error?.name === 'NotAllowedError') return '系统阻止了自动播放';
  if (error?.name === 'AbortError') return '播放已取消';
  return error?.message || '播放失败，请稍后重试';
};

// 复用 SigmaView 已有的 jello:toast 全局事件通道向用户提示
const notifyUser = (message) => {
  if (!message || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent('jello:toast', { detail: message }));
  } catch {
    /* toast 不可用时静默 */
  }
};

const clearAutoAdvance = () => {
  if (autoAdvanceTimer) {
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
  }
};

const clearPendingSeek = () => {
  if (cancelPendingSeek) {
    cancelPendingSeek();
    cancelPendingSeek = null;
  }
};

const haltPlayback = (store) => {
  loadToken += 1;
  clearAutoAdvance();
  clearPendingSeek();
  recovering = false;
  stopPlaybackPersistLoop();
  stopDecodeAnalysis();
  if (audio) {
    audio.pause();
    audio.src = '';
  }
  store.playing = false;
  store.loading = false;
  store.error = '';
  store.trial = false;
  store.resolvedQuality = '';
  store.qualityLabel = '';
  store.qualityOptions = [];
};

// 音量合成器式二级音量（设置页「应用音量」）：与主界面音量相乘后输出。
// settings.volume 仍是主界面的媒体音量，这里只做应用级整体缩放
const masterVolumeScale = () => {
  const master = Number(useSettingsStore().masterVolume);
  return Number.isFinite(master) ? Math.min(1, Math.max(0, master)) : 1;
};

// Web Audio gain 优先（音频图激活时元素音量恒为 1，避免重复衰减或回退为 1）
const syncOutputVolume = (store, volumePercent = store?.volume ?? 100) => {
  const effective = (clampPercent(volumePercent) / 100) * masterVolumeScale();
  if (!applyOutputVolume(effective, false)) {
    ensureAudio(store).volume = effective;
  }
  return effective;
};

const ensureAudio = (store) => {
  // 始终重绑到最新 store：audio 元素是单例，但 store 可能重建（测试/热更新）
  boundStore = store;
  if (audio) return audio;

  audio = new Audio();
  audio.preload = 'auto';
  // Spectrum sampling needs CORS-enabled media; Kugou CDNs return ACAO: *
  audio.crossOrigin = 'anonymous';
  audio.volume = (clampPercent(store?.volume ?? 100) / 100) * masterVolumeScale();

  audio.addEventListener('play', () => {
    if (boundStore) boundStore.playing = true;
    startPlaybackPersistLoop();
  });
  audio.addEventListener('pause', () => {
    if (boundStore) boundStore.playing = false;
    stopPlaybackPersistLoop();
    persistPlaybackState(boundStore);
  });
  audio.addEventListener('ended', () => {
    boundStore?.handleEnded();
  });
  audio.addEventListener('error', () => {
    if (!boundStore || !audio?.src) return;
    console.warn('[player] 元素错误:', audio.error?.code, audio.error?.message || '');
    // MEDIA_ERR_ABORTED(1) 是快速切歌时旧 src 被新加载打断的正常噪音，
    // 异步到达时新歌往往已在播——不能置 playing=false 也不能报错
    if (audio.error?.code === 1) return;
    boundStore.playing = false;
    boundStore.handleSourceError();
  });

  return audio;
};

export const usePlayerStore = defineStore('player', {
  state: () => ({
    queue: [],
    index: -1,
    playing: false,
    loading: false,
    volume: 100,
    mode: 1,
    error: '',
    loudness: null,
    initialized: false,
    // 当前曲目实际解析出的音质信息（isTrial=true 表示只有试听片段）
    trial: false,
    resolvedQuality: '',
    qualityLabel: '',
    qualityOptions: [],
    // 失败恢复计数：连续失败自动跳歌 / 同曲音质降级
    failStreak: 0,
    qualityRetries: 0,
    qualityRetryHash: '',
    autoAdvanceDelayMs: 3000,
    // 随机模式历史栈：按实际播放顺序记录队列索引，
    // shuffleCursor 指向当前曲目在栈中的位置（回溯后 next 可沿栈前进）
    shuffleHistory: [],
    shuffleCursor: -1,
    // 本轮已播集合：整轮播完前随机选歌不重复，播完开新一轮
    shuffleCycle: []
  }),

  getters: {
    currentSong: (state) => state.queue[state.index] || null,
    currentPlaybackModeIndex: (state) => state.mode,
    // 主界面音量 × 应用音量（音量合成器式二级音量），0-1
    effectiveVolume() {
      return (this.volume / 100) * masterVolumeScale();
    },
    audio() {
      return ensureAudio(this);
    }
  },

  actions: {
    initialize() {
      if (this.initialized) return;
      this.initialized = true;
      const settings = useSettingsStore();
      const volume = Number(settings.volume);
      this.volume = clampPercent((Number.isFinite(volume) ? volume : 1) * 100);
      syncOutputVolume(this, this.volume);
      bindUnloadPersistHooks();
      void this.restorePersistedState();
    },

    // 启动恢复：拉取主进程持久化的队列/索引/模式/进度。
    // 不自动播放：只填充状态；进度通过一次性 pendingRestoreSeek
    // 在用户首次加载该曲目（hash 匹配）时随 loadedmetadata 定位。
    // 任何缺失/损坏都静默按空启动。
    async restorePersistedState() {
      if (typeof window === 'undefined' || !window.jello?.playbackState?.get) return;
      let state;
      try {
        state = await window.jello.playbackState.get();
      } catch {
        return;
      }
      const queue = Array.isArray(state?.queue) ? state.queue.filter((song) => song?.hash) : [];
      if (!queue.length) return;
      const index = Number.isInteger(state.index) && state.index >= 0 && state.index < queue.length
        ? state.index
        : 0;
      const mode = [0, 1, 2].includes(state.mode) ? state.mode : 1;
      const progress = Number(state.progress);

      // 与手动换列表同等待遇：复位失败计数，避免恢复触发自动跳歌连锁
      clearAutoAdvance();
      this.failStreak = 0;
      this.qualityRetries = 0;
      this.qualityRetryHash = '';

      this.queue = queue;
      this.index = index;
      this.mode = mode;
      this.resetShuffleTracking(index);

      if (Number.isFinite(progress) && progress > 0) {
        pendingRestoreSeek = { hash: queue[index].hash, seconds: progress };
      }
      // 不在启动时取址加载：离线场景会触发失败降级/自动跳歌连锁，违背「恢复不自动播」。
      // 用户首次播放该曲目时 loadCurrent 消费 pendingRestoreSeek，随 loadedmetadata 定位。
    },

    applyPersistedVolume(fraction) {
      const value = Number(fraction);
      if (!Number.isFinite(value)) return;
      const next = clampPercent(value * 100);
      if (next === this.volume) return;
      this.volume = next;
      syncOutputVolume(this, next);
    },

    async loadCurrent({ keepTime = false, resume = true, qualityOverride = '' } = {}) {
      const song = this.currentSong;
      if (!song?.hash) return;

      const element = ensureAudio(this);
      const token = ++loadToken;
      // 启动恢复的定位在这里消费：仅 hash 与保存曲目一致时生效
      const resumeAt = keepTime ? element.currentTime : consumeRestoreSeek(song);

      // 新的加载取代排队中的自动跳歌与未触发的定位监听
      clearAutoAdvance();
      clearPendingSeek();
      element.pause();
      this.playing = false;
      this.loading = true;
      this.error = '';
      this.trial = false;
      this.resolvedQuality = '';
      this.qualityLabel = '';

      try {
        const settings = useSettingsStore();
        const result = await getSongUrl(song, qualityOverride || settings.quality || '320');
        if (token !== loadToken) return;

        this.trial = !!result.isTrial;
        this.resolvedQuality = result.quality || '';
        this.qualityLabel = result.qualityLabel || '';
        this.qualityOptions = Array.isArray(result.qualityOptions) ? result.qualityOptions : [];

        // 主动降级提示：取址侧沿阶梯只组账号可用的档位（privilege level===0 的
        // 档位已丢弃），实际档位低于请求档位即「这首歌/这个账号没有该音质」。
        // 同曲音质重试的请求档位本身已降，不会重复触发本提示；试听片段单独说明
        const requestedQuality = qualityOverride || settings.quality || '320';
        const actualIndex = QUALITY_VALUES.indexOf(this.resolvedQuality);
        const requestedIndex = QUALITY_VALUES.indexOf(requestedQuality);
        if (actualIndex >= 0 && requestedIndex > actualIndex) {
          notifyUser(`「${song.name || '当前歌曲'}」暂无${qualityLabelText(requestedQuality) || requestedQuality}音源，已自动改用${qualityLabelText(this.resolvedQuality) || this.resolvedQuality}${this.trial ? '（试听片段）' : ''}`);
        } else if (this.trial) {
          notifyUser(`「${song.name || '当前歌曲'}」仅提供试听片段`);
        }

        // 响度规格化/自定义输出设备需要 Web Audio 音频图（MediaElementSource 只能绑定一次）
        if (settings.loudnessNormalization || settings.audioOutputDevice !== 'default') {
          void ensureAudioGraph(element);
        }

        // ===== 自解码频谱链路（边下边播）：可听路径立即用远程 URL 出声
        //（jello-media 带 CORS 头，tap/预读可用），整首字节在后台取回后只接管
        // 频谱分析、不动可听元素；mp4 闸门预探测好的 blob 仍立即使用。
        // 取字节失败/解码配置无效 → decode 为 null，就地走 tap+预读链路。=====
        stopDecodeAnalysis();   // 先停上一首的解码 Worker（旧 blob 在 src 切换后回收）
        const prepared = consumePreparedMedia(result.url);
        if (prepared?.decode) {
          element.src = prepared.src;
        } else {
          element.src = result.url;
        }
        syncOutputVolume(this, this.volume);
        element.playbackRate = Number(settings.playbackRate) || 1;
        this.loudness = result.loudness || null;
        setLoudnessEnabled(!!settings.loudnessNormalization);
        applyLoudnessData(this.loudness);
        void setAudioOutputDevice(element, settings.audioOutputDevice || 'default');
        if (prepared?.decode) {
          // mp4 闸门路径：字节已备好，播放前挂分析（与旧行为一致）
          startDecodeAnalysis(element, prepared.decode);
        } else {
          // 后台准备：完成且仍是当前这首歌时接管频谱；失败保持 tap 链路。
          // 预算放宽到 8s：出声已不被它阻塞，旧 2500ms 是阻塞式设计的遗留值，
          // 会让主元素/预读/后台三路并行下载抢带宽时频繁超时回落 tap
          void prepareSelfDecode({ url: result.url, extName: result.extName, budgetMs: 8000 })
            .then((media) => {
              const revokeBlob = () => {
                if (media.decode?.blobUrl) {
                  try { URL.revokeObjectURL(media.decode.blobUrl); } catch { /* ignore */ }
                }
              };
              if (token !== loadToken) {
                revokeBlob();
                return;
              }
              // 接管窗口：只允许在歌曲开头（≤5s）从 tap 切到自解码。两条链路的
              // 窗几何/量纲不同，歌曲中途切换会让条高瞬时跳变（「乱跳」）；而
              // 完成时间取决于网络（0~8s 任意时刻），不切窗口就等于把观感交给
              // 网速抽签。窗口外一律本首坚持 tap，保证同一首歌内路径恒定。
              const TAKEOVER_GRACE_SECONDS = 5;
              if (media.decode && element.currentTime <= TAKEOVER_GRACE_SECONDS) {
                // 预设 2（legacy）下频谱不接管（startDecodeAnalysis 返回 false），
                // blob 无人引用须就地回收，否则每首歌泄漏一个整曲 blob
                if (!startDecodeAnalysis(element, media.decode)) revokeBlob();
              } else {
                revokeBlob();
                stopDecodeAnalysis();
              }
            })
            .catch(() => {
              if (token === loadToken) stopDecodeAnalysis();
            });
        }
        if (resumeAt > 0) {
          const seekToken = token;
          const onLoadedMetadata = () => {
            if (cancelPendingSeek === cancel) cancelPendingSeek = null;
            element.removeEventListener?.('loadedmetadata', onLoadedMetadata);
            if (seekToken !== loadToken) return;
            try {
              element.currentTime = resumeAt;
            } catch {
              /* ignore seek failures */
            }
          };
          const cancel = () => {
            element.removeEventListener?.('loadedmetadata', onLoadedMetadata);
          };
          cancelPendingSeek = cancel;
          element.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
        }
        if (resume) await element.play();

        // 预热下一首：当前歌播放期间备好下一首的字节，下一首开播即 blob 播放 +
        // 自解码接管（路径从头恒定，观感不再被网速抽签），起播窗口内也不再出现
        // 三路并发下载。预测依据 index+1，随机模式猜错只浪费一次 fetch。
        if (settings.spectrum) {
          const nextSong = this.queue[(this.index + 1) % this.queue.length];
          if (nextSong?.hash && nextSong.hash !== song.hash) {
            void getSongUrl(nextSong, settings.quality || '320')
              .then((nextResult) => prefetchSelfDecode({
                url: nextResult.url,
                extName: nextResult.extName,
                budgetMs: 8000
              }))
              .catch(() => { /* 预热失败不影响播放 */ });
          }
        }

        // 起播诊断（2.5s 后采样一次）：区分「在播但无声」与「根本没播起来」，
        // 附带音频图状态（context/各级增益/预读/接管）
        const diagToken = token;
        setTimeout(() => {
          if (diagToken !== loadToken) return;
          console.info('[player] 起播诊断:', JSON.stringify({
            time: Number((element.currentTime || 0).toFixed(2)),
            duration: Number.isFinite(element.duration) ? Math.round(element.duration) : null,
            paused: element.paused,
            readyState: element.readyState,
            networkState: element.networkState,
            error: element.error ? `${element.error.code}:${element.error.message || ''}` : null,
            graph: getAudioGraphDiagnostics()
          }));
        }, 2500);

        // 播放成功即视为恢复：复位连续失败计数；
        // 降级计数按「同一首歌累计」，仅在换歌成功后归零（同曲最多降级 2 次）
        if (token === loadToken) {
          this.failStreak = 0;
          if (this.qualityRetryHash !== song.hash) {
            this.qualityRetryHash = song.hash;
            this.qualityRetries = 0;
          }
          // 换歌完成即落盘一次（loading 中 progress 按 0 记录）
          persistPlaybackState(this);
        }
      } catch (error) {
        // 播放被新加载打断/取消（AbortError）是快速切歌的正常竞态：
        // 新 load 自会接管播放，绝不进失败恢复（排自动跳歌会把用户
        // 最后点中的、还在缓冲的歌打断——「快速切几首就不播」的元凶）
        if (error?.name === 'AbortError') return;
        if (token === loadToken) {
          this.playing = false;
          this.error = playbackErrorText(error);
          this.handleLoadFailure(error);
        }
      } finally {
        if (token === loadToken) {
          recovering = false;
          this.loading = false;
        }
      }
    },

    // 取址/play 失败：格式不支持先降级重试，其余直接排定自动跳歌
    handleLoadFailure(error) {
      if (error?.name === 'NotSupportedError' && this.requestQualityRetry('音源格式不受支持')) return;
      this.scheduleAutoAdvance();
    },

    // 音源 error 事件：MEDIA_ERR_SRC_NOT_SUPPORTED(4) 走降级，其余仅提示
    handleSourceError() {
      if (recovering) return;
      const code = audio?.error?.code;
      if (code && code !== 4) {
        this.error = '音频加载失败';
        notifyUser(this.error);
        return;
      }
      if (this.requestQualityRetry('音源不可用')) return;
      this.error = this.qualityRetries > 0
        ? `无法播放「${this.currentSong?.name || '当前歌曲'}」，已尝试降低音质仍失败`
        : `无法播放「${this.currentSong?.name || '当前歌曲'}」`;
      this.scheduleAutoAdvance();
    },

    // 同一首歌最多降级 MAX_QUALITY_RETRIES 次；换歌后计数自动复位
    requestQualityRetry(reason) {
      const song = this.currentSong;
      if (!song?.hash || recovering) return false;
      if (this.qualityRetryHash !== song.hash) {
        this.qualityRetryHash = song.hash;
        this.qualityRetries = 0;
      }
      if (this.qualityRetries >= MAX_QUALITY_RETRIES) return false;
      // 从实际解析出的档位往下退；尚未解析出档位时直接退到 128
      const next = this.resolvedQuality ? nextLowerQuality(this.resolvedQuality) : '128';
      if (!next) return false;

      this.qualityRetries += 1;
      recovering = true;
      notifyUser(`${reason}，改用${qualityLabelText(next) || next}音质重试（${this.qualityRetries}/${MAX_QUALITY_RETRIES}）`);
      void this.loadCurrent({ qualityOverride: next });
      return true;
    },

    // 连续失败自动跳歌：3 秒后切下一首，连续 5 次仍失败则停止并提示
    scheduleAutoAdvance() {
      if (this.queue.length < 2) {
        // 单曲/空队列无处可跳，只提示，避免定时循环
        if (this.error) notifyUser(this.error);
        return;
      }
      if (this.failStreak >= MAX_CONSECUTIVE_FAILURES) {
        this.failStreak = 0;
        this.error = '连续多首歌曲无法播放，已停止自动切歌，请手动选择歌曲';
        notifyUser(this.error);
        return;
      }
      this.failStreak += 1;
      this.error = `${this.error || '当前歌曲无法播放'}，3 秒后自动切换下一首`;
      notifyUser(this.error);
      clearAutoAdvance();
      autoAdvanceTimer = setTimeout(() => {
        autoAdvanceTimer = null;
        // 这 3 秒里可能出现的「不该跳」状态：
        // - 用户已手动切歌且在播（playing=true）
        // - 最后一首歌的 play() 还在缓冲（loading=true：await play() 未 settle
        //   时 loadCurrent 的 finally 尚未执行）——跳走会把刚点中的歌打断
        // 自动跳歌只服务于「真的停着」的状态
        if (this.playing || this.loading) return;
        this.playNext();
      }, this.autoAdvanceDelayMs);
    },

    reloadCurrent() {
      if (!this.currentSong) return;
      const element = ensureAudio(this);
      if (!element.src) return;
      void this.loadCurrent({ keepTime: true, resume: !element.paused });
    },

    playSongList(songs, hash) {
      const list = Array.isArray(songs) ? songs.filter((song) => song?.hash) : [];
      if (!list.length) return;

      // 用户手动换列表：复位连续失败计数并取消排队中的自动跳歌
      clearAutoAdvance();
      this.failStreak = 0;
      this.queue = list;
      const index = hash ? list.findIndex((song) => song.hash === hash) : -1;
      this.index = index >= 0 ? index : 0;
      // 整份列表被替换：随机历史全部失效，以当前曲目重新起栈
      this.resetShuffleTracking(this.index);
      void this.loadCurrent();
    },

    playIndex(index) {
      if (index < 0 || index >= this.queue.length) return;
      this.failStreak = 0;
      this.index = index;
      // 随机模式下的手选曲目也是「实际播放过」：入历史栈供上一首回溯
      if (this.mode === 0) this.noteShufflePlay(index);
      void this.loadCurrent();
    },

    removeFromQueue(index) {
      if (index < 0 || index >= this.queue.length) return;
      const removedCurrent = index === this.index;
      const wasActive = this.playing || this.loading;
      this.queue.splice(index, 1);
      if (!this.queue.length) {
        this.index = -1;
        this.resetShuffleTracking();
        haltPlayback(this);
        persistPlaybackState(this);
        return;
      }
      if (index < this.index) this.index -= 1;
      else if (this.index >= this.queue.length) {
        this.index = this.queue.length - 1;
      }
      this.pruneShuffleHistory(index);
      if (removedCurrent) {
        if (wasActive) {
          void this.loadCurrent();
        } else {
          haltPlayback(this);
        }
      }
      persistPlaybackState(this);
    },

    clearQueue() {
      haltPlayback(this);
      this.queue = [];
      this.index = -1;
      this.failStreak = 0;
      this.resetShuffleTracking();
      persistPlaybackState(this);
    },

    // ===== 随机模式历史栈 =====

    // 清空历史（换列表/清队列/切模式），seedIndex >= 0 时以当前曲目起栈
    resetShuffleTracking(seedIndex = -1) {
      this.shuffleHistory = [];
      this.shuffleCursor = -1;
      this.shuffleCycle = [];
      if (seedIndex >= 0 && seedIndex < this.queue.length) this.noteShufflePlay(seedIndex);
    },

    // 记录一次实际播放：截掉回溯后未再前进的「未来」分支再入栈
    noteShufflePlay(index) {
      if (!Number.isInteger(index) || index < 0 || index >= this.queue.length) return;
      if (this.shuffleCursor < this.shuffleHistory.length - 1) {
        this.shuffleHistory = this.shuffleHistory.slice(0, this.shuffleCursor + 1);
      }
      this.shuffleHistory.push(index);
      this.shuffleCursor = this.shuffleHistory.length - 1;
      this.markShuffleCyclePlayed(index);
    },

    markShuffleCyclePlayed(index) {
      if (!this.shuffleCycle.includes(index)) this.shuffleCycle.push(index);
      // 整队播完 → 开新一轮（下一首起允许重复）
      if (this.shuffleCycle.length >= this.queue.length) this.shuffleCycle = [];
    },

    // 本轮未播的索引里等概率挑一个；本轮播完则自动开新轮（始终避开当前曲）
    pickShuffleIndex() {
      const total = this.queue.length;
      if (total <= 1) return Math.max(0, this.index);
      let candidates = [];
      for (let i = 0; i < total; i += 1) {
        if (i !== this.index && !this.shuffleCycle.includes(i)) candidates.push(i);
      }
      if (!candidates.length) {
        this.shuffleCycle = [];
        for (let i = 0; i < total; i += 1) {
          if (i !== this.index) candidates.push(i);
        }
      }
      return candidates[Math.floor(Math.random() * candidates.length)];
    },

    // 队列删歌后修正历史栈：剔除被删索引、其后索引整体前移，游标跟随当前位置
    pruneShuffleHistory(removedIndex) {
      const remap = (entry) => (entry === removedIndex ? null : (entry > removedIndex ? entry - 1 : entry));
      const nextHistory = [];
      let nextCursor = -1;
      for (let i = 0; i < this.shuffleHistory.length; i += 1) {
        const mapped = remap(this.shuffleHistory[i]);
        if (mapped === null) continue;
        if (i === this.shuffleCursor) nextCursor = nextHistory.length;
        nextHistory.push(mapped);
      }
      this.shuffleHistory = nextHistory;
      this.shuffleCycle = this.shuffleCycle.map(remap).filter((entry) => entry !== null);
      this.shuffleCursor = nextCursor >= 0
        ? nextCursor
        : Math.min(this.shuffleCursor, this.shuffleHistory.length - 1);
    },

    togglePlayPause() {
      const element = ensureAudio(this);
      if (!element.src || element.error || !this.currentSong) {
        void this.loadCurrent();
        return;
      }
      if (element.paused) {
        void element.play().catch((error) => {
          this.playing = false;
          this.error = playbackErrorText(error);
        });
      } else {
        element.pause();
      }
    },

    pause() {
      ensureAudio(this).pause();
    },

    playNext() {
      if (!this.queue.length) return;
      if (this.queue.length === 1) {
        void this.loadCurrent();
        return;
      }
      if (this.mode === 0) {
        // 回溯过历史（上一首）时先沿栈前进重放，栈尾才随机挑新歌
        const forward = this.shuffleHistory[this.shuffleCursor + 1];
        if (this.shuffleCursor >= 0 && Number.isInteger(forward) && forward < this.queue.length) {
          this.shuffleCursor += 1;
          this.index = forward;
        } else {
          this.index = this.pickShuffleIndex();
          this.noteShufflePlay(this.index);
        }
      } else {
        this.index = (this.index + 1) % this.queue.length;
      }
      void this.loadCurrent();
    },

    playPrevious() {
      if (!this.queue.length) return;
      if (this.queue.length === 1) {
        void this.loadCurrent();
        return;
      }
      if (this.mode === 0) {
        // 沿历史栈回退到上一首实际播放过的歌
        const backward = this.shuffleHistory[this.shuffleCursor - 1];
        if (this.shuffleCursor > 0 && Number.isInteger(backward) && backward < this.queue.length) {
          this.shuffleCursor -= 1;
          this.index = backward;
        } else {
          // 栈头无更早历史：随机挑一首插到栈首（游标指向新歌，next 可原路返回）
          const picked = this.pickShuffleIndex();
          this.shuffleHistory.unshift(picked);
          this.shuffleCursor = 0;
          this.markShuffleCyclePlayed(picked);
          this.index = picked;
        }
      } else {
        this.index = (this.index - 1 + this.queue.length) % this.queue.length;
      }
      void this.loadCurrent();
    },

    handleEnded() {
      const element = ensureAudio(this);
      if (this.mode === 2) {
        element.currentTime = 0;
        void element.play().catch(() => {});
        return;
      }
      this.playNext();
    },

    togglePlaybackMode() {
      this.mode = (this.mode + 1) % 3;
      // 切模式即清随机历史（旧版同款），以当前曲目重新起栈
      this.resetShuffleTracking(this.index);
      persistPlaybackState(this);
    },

    seekBy(delta) {
      const element = ensureAudio(this);
      if (!element.src || !Number.isFinite(element.duration)) return;
      element.currentTime = Math.max(0, Math.min(element.duration, element.currentTime + delta));
    },

    changeVolume(delta) {
      this.setVolumePercent(this.volume + delta);
    },

    setPlaybackRate(rate) {
      const next = Number(rate) || 1;
      const element = ensureAudio(this);
      // 倍速只作用于可听元素：tap 回退链路的预读元素跟随倍速；
      // mp3 自解码链路恒 1x（原版无倍速功能，syncLookahead 内部对其无操作）
      element.playbackRate = next;
      syncLookahead(element.currentTime, this.playing, next, true);
    },

    // 响度开关变化时重算增益（保留当前歌曲的响度数据）
    applyLoudnessSetting(enabled) {
      setLoudnessEnabled(enabled === true);
      if (enabled) void ensureAudioGraph(ensureAudio(this));
      applyLoudnessData(this.loudness);
    },

    applyOutputDevice(deviceId) {
      void setAudioOutputDevice(ensureAudio(this), deviceId || 'default');
    },

    setVolumePercent(value) {
      const next = clampPercent(value);
      this.volume = next;
      // Web Audio gain 优先（频谱启用时音频走音频图）；否则直接设元素音量
      syncOutputVolume(this, next);

      if (persistTimer) clearTimeout(persistTimer);
      persistTimer = setTimeout(() => {
        persistTimer = null;
        const settings = useSettingsStore();
        void settings.update({ volume: next / 100 }).catch(() => {});
      }, 500);
    },

    // 设置页「应用音量」（音量合成器式二级音量）变化时重放当前音量：
    // 与 setVolumePercent 同路径（Web Audio gain 优先，元素兜底）
    applyMasterVolume() {
      syncOutputVolume(this, this.volume);
    }
  }
});
