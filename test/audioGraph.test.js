import test from 'node:test';
import assert from 'node:assert/strict';

class FakeGainNode {
  constructor() {
    this.gain = {
      value: 1,
      setValueAtTime: (val) => {
        this.gain.value = val;
      }
    };
  }

  connect() {}
}

class FakeAudioWorkletNode {
  constructor() {
    this.port = { onmessage: null };
  }

  connect() {}
}

class FakeMediaElementSource {
  connect() {}
}

class FakeAudio {
  constructor(initialVolume = 1) {
    this.volume = initialVolume;
    this.muted = false;
    this.src = '';
    this.crossOrigin = '';
    this.preload = '';
    this.paused = true;
    this.currentTime = 0;
    this.playbackRate = 1;
  }

  addEventListener() {}
  removeEventListener() {}
  removeAttribute() {}
  load() {}
  pause() { this.paused = true; }
}

let contextCount = 0;
let mediaSourceCount = 0;
const createdContexts = [];

class FakeAudioContext {
  constructor() {
    contextCount += 1;
    this.state = 'running';
    this.sampleRate = 48000;
    this.currentTime = 0;
    this.destination = {};
    this.gainNodes = [];
    this.audioWorklet = {
      addModule: async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    };
    createdContexts.push(this);
  }

  createMediaElementSource() {
    mediaSourceCount += 1;
    return new FakeMediaElementSource();
  }

  createGain() {
    const node = new FakeGainNode();
    this.gainNodes.push(node);
    return node;
  }

  resume() {
    this.state = 'running';
    return Promise.resolve();
  }

  close() {
    return Promise.resolve();
  }
}

globalThis.Audio = FakeAudio;
globalThis.AudioWorkletNode = FakeAudioWorkletNode;
globalThis.window = {
  AudioContext: FakeAudioContext,
  location: { href: 'http://127.0.0.1:5173/' }
};

const {
  applyOutputVolume,
  ensureAudioGraph,
  startSpectrum,
  stopSpectrum
} = await import('../src/services/audio/spectrum.js');

test('concurrent ensureAudioGraph and startSpectrum share one AudioContext and preserve volume', async () => {
  const audio = new FakeAudio(0.4);
  applyOutputVolume(0.4, false);

  const [graphReady, spectrumReady] = await Promise.all([
    ensureAudioGraph(audio),
    startSpectrum(audio, {
      getSong: () => null,
      isPlaying: () => false,
      getVolume: () => 0.4,
      getMuted: () => false,
      send: () => {}
    })
  ]);

  assert.equal(graphReady, true);
  assert.equal(spectrumReady, true);
  assert.equal(contextCount, 1);
  // 主播放器 + 预读播放器各绑定一次，绝不重复建图
  assert.equal(mediaSourceCount, 2);
  assert.equal(audio.volume, 1);
  // 第一个 gainNode 为 volumeGainNode，应保持 0.4 而非回弹到 1
  assert.equal(createdContexts[0].gainNodes[0].gain.value, 0.4);

  stopSpectrum(() => {});
});
