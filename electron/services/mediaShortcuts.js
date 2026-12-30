import { globalShortcut } from 'electron';

// 媒体键（播放/暂停、上一首、下一首、停止）由系统保留语义，固定注册、不参与自定义：
// Windows 上 globalShortcut 抢占媒体键会导致 Chromium 无法向系统注册活动 SMTC 会话，
// 因此 Windows 交由 navigator.mediaSession / SMTC 原生接管，仅在非 Windows 平台注册兜底热键。
const FIXED_MEDIA_KEYS = Object.freeze([
  ['MediaPlayPause', 'toggle'],
  ['MediaNextTrack', 'next'],
  ['MediaPreviousTrack', 'previous'],
  ['MediaStop', 'pause']
]);

export const shouldRegisterGlobalMediaKeys = (platform = process.platform) => platform !== 'win32';

let handlers = null;
const ownedAccelerators = new Set();

export const registerMediaKeys = (injectedHandlers, platform = process.platform) => {
  handlers = injectedHandlers;
  if (!shouldRegisterGlobalMediaKeys(platform)) return;
  for (const [accelerator, command] of FIXED_MEDIA_KEYS) {
    if (ownedAccelerators.has(accelerator)) continue;
    try {
      if (globalShortcut.register(accelerator, () => handlers?.sendCommand(command))) {
        ownedAccelerators.add(accelerator);
      }
    } catch {
      /* 媒体键被别的程序占住：静默跳过 */
    }
  }
};

export const stopMediaKeys = () => {
  for (const accelerator of [...ownedAccelerators]) {
    try {
      globalShortcut.unregister(accelerator);
    } catch {
      /* ignore */
    }
    ownedAccelerators.delete(accelerator);
  }
};
