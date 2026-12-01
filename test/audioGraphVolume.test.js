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

const createdContexts = [];

class FakeAudioContext {
  constructor() {
    this.state = 'running';
    this.sampleRate = 48000;
    this.currentTime = 0;
    this.destination = {};
    this.gainNodes = [];
    this.audioWorklet = {
      addModule: async () => {}
    };
    createdContexts.push(this);
  }

  createMediaElementSource() {
    return new FakeMediaElementSource();
  }

  createGain() {
    const node = new FakeGainNode();
    this.gainNodes.push(node);
    return node;
  }

  resume() {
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
  ensureAudioGraph
} = await import('../src/services/audio/spectrum.js');

test('ensureAudioGraph without spectrum preserves element/output volume instead of blasting 100%', async () => {
  const audio = new FakeAudio(0.35);
  const ready = await ensureAudioGraph(audio);
  assert.equal(ready, true);
  assert.equal(audio.volume, 1);
  assert.equal(createdContexts[0].gainNodes[0].gain.value, 0.35);

  // 音频图已激活时 applyOutputVolume 返回 true 并只更新 gainNode
  assert.equal(applyOutputVolume(0.2, false), true);
  assert.equal(createdContexts[0].gainNodes[0].gain.value, 0.2);
  assert.equal(audio.volume, 1);
});
