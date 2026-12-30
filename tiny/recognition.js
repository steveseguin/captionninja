// Adapt the streaming worker to the capture pages' SpeechRecognition handlers.
export class TinyRecognition {
  createWorker() {
    if (!navigator.mediaDevices || !window.AudioWorkletNode) {
      throw new Error('Microphone capture needs HTTPS or localhost and a browser with AudioWorklet.');
    }
    this.worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
    this.worker.onerror = () => this.fail('Could not start the TinyASR worker.');
    this.worker.onmessage = ({ data }) => this.receive(data);
  }

  // Load the actual decoder session without opening a second microphone.
  prepare(lang) {
    this.sessionLang = lang;
    this.createWorker();
    return new Promise((resolve, reject) => {
      this.loading = { resolve, reject };
      this.worker.postMessage({ type: 'start', lang });
    });
  }

  start() {
    if (this.stopping) {
      this.restart = true;
      return;
    }
    if (this.active) return;
    if (this.prepared && this.sessionLang !== this.lang) this.abort();
    this.active = true;
    this.sessionLang = this.lang;
    this.pending = 0;
    if (this.prepared) {
      this.prepared = false;
      this.openMicrophone();
      return;
    }
    this.onstatus('Loading TinyASR...');
    try {
      if (!this.worker) this.createWorker();
      this.worker.postMessage({ type: 'start', lang: this.sessionLang });
    } catch (error) {
      this.fail(error.message);
    }
  }

  receive(data) {
    if (data.type === 'ready') {
      if (this.loading) {
        this.prepared = true;
        this.loading.resolve();
        this.loading = null;
        return;
      }
      this.openMicrophone();
    } else if (data.type === 'processed') {
      this.pending -= data.samples;
    } else if (data.type === 'final' || data.type === 'preview') {
      const result = [{ transcript: data.text }];
      result.isFinal = data.type === 'final';
      if (result.isFinal || !this.stopping) {
        this.onresult({ resultIndex: 0, results: [result], lang: this.sessionLang,
          startMs: data.startMs, endMs: data.endMs });
      }
    } else if (data.type === 'end') {
      this.active = this.stopping = false;
      this.onstatus('');
      this.onend({ type: 'end' });
      if (this.restart) {
        this.restart = false;
        this.start();
      }
    } else if (data.type === 'error') {
      this.fail(data.message);
    }
  }

  async openMicrophone() {
    this.onstatus('Waiting for microphone...');
    const worker = this.worker;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (this.worker !== worker) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;
      try {
        this.context = new AudioContext({ sampleRate: 16000 });
        this.source = this.context.createMediaStreamSource(stream);
      } catch (error) {
        // Firefox can require the microphone and graph to have the same rate.
        if (error.name !== 'NotSupportedError') throw error;
        if (this.context) this.context.close();
        this.context = new AudioContext();
        this.source = this.context.createMediaStreamSource(stream);
      }
      const context = this.context;
      await context.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
      if (this.worker !== worker) return;
      await context.resume();
      if (this.worker !== worker) return;
      const node = this.node = new AudioWorkletNode(context, 'tiny-pcm', {
        channelCount: 1, channelCountMode: 'explicit'
      });
      node.port.onmessage = ({ data }) => {
        if (data === 'stopped') {
          this.finish();
        } else if (data.type === 'silence') {
          worker.postMessage(data);
        } else {
          this.pending += data.length;
          worker.postMessage(data, [data.buffer]);
          if (!this.stopping && this.pending > 5 * 16000) {
            this.stop();
            this.onerror({ error: 'slow', message: 'Recognition fell behind. Close other apps and resume.' });
          }
        }
      };
      node.onprocessorerror = () => this.fail('Audio capture failed.');
      if (context.sampleRate > 16000) {
        const filter = context.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 7000;
        this.source.connect(filter).connect(node);
      } else {
        this.source.connect(node);
      }
      node.connect(context.destination);
      stream.getAudioTracks()[0].onended = () => {
        this.stop();
        this.onerror({ error: 'audio-capture', message: 'Microphone disconnected.' });
      };
      this.onstatus('Listening');
      this.onstart();
    } catch (error) {
      if (this.worker === worker) this.fail(error.message);
    }
  }

  stop() {
    this.restart = false;
    if (!this.active || this.stopping) return;
    if (!this.node) {
      this.abort();
      this.onend({ type: 'end' });
      return;
    }
    this.stopping = true;
    this.onstatus('Finishing...');
    this.source.disconnect();
    this.stream.getTracks().forEach(track => track.stop());
    // Flush the incomplete worklet frame before finishing the decoder.
    this.node.port.postMessage('stop');
    this.timer = setTimeout(() => this.finish(), 1000);
  }

  finish() {
    this.closeAudio();
    this.worker.postMessage('stop');
  }

  closeAudio() {
    clearTimeout(this.timer);
    if (this.node) {
      this.node.onprocessorerror = null;
      this.node.port.close();
    }
    if (this.stream) this.stream.getTracks().forEach(track => track.stop());
    if (this.context) this.context.close();
    this.stream = this.source = this.context = this.node = null;
  }

  abort() {
    this.closeAudio();
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.active = this.stopping = this.restart = this.prepared = false;
    if (this.onstatus) this.onstatus('');
  }

  fail(message) {
    this.abort();
    if (this.loading) {
      this.loading.reject(new Error(message));
      this.loading = null;
      return;
    }
    this.onerror({ error: 'tinyasr', message });
    this.onend({ type: 'end' });
  }
}

// Leave the old result handler attached through stop(), since the last
// final can arrive just before end. Replace the normal auto-restart handler.
export async function stopForSwitch(current) {
  if (!current) return;
  const local = current instanceof TinyRecognition;
  if (local ? current.active : !current.ended) {
    await new Promise(resolve => {
      // Some native services never send end after a service failure.
      const timeout = local ? null : setTimeout(resolve, 2000);
      current.onend = () => {
        clearTimeout(timeout);
        resolve();
      };
      try { current.stop(); } catch (_) { current.onend(); }
    });
  }
  current.onstart = current.onresult = current.onend = current.onerror = null;
  try { current.abort(); } catch (_) {}
}

export function updateSpeechURL(tiny) {
  const url = new URL(location.href);
  if (tiny) url.searchParams.set('tinyasr', '1');
  else url.searchParams.delete('tinyasr');
  history.replaceState(history.state, '', url);
  return url.searchParams;
}
