// Like Caption Local's PCM worklet, flush the tail before acknowledging stop.
// TinyASR consumes 40 ms frames. Some browsers require the device sample rate.
class TinyPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(640);
    this.offset = 0;
    this.remaining = sampleRate;
    this.sum = 0;
    this.quietFrames = 0;
    this.skipped = 0;
    this.port.onmessage = ({ data }) => {
      if (data !== 'stop') return;
      this.stopped = true;
      this.flushSilence();
      if (this.offset) this.port.postMessage(this.frame.slice(0, this.offset));
      this.port.postMessage('stopped');
    };
  }

  flushSilence() {
    if (this.skipped) {
      this.port.postMessage({ type: 'silence', samples: this.skipped });
      this.skipped = 0;
    }
  }

  sendFrame() {
    this.offset = 0;
    // After four seconds of literal zeros, reuse this buffer and send just
    // the elapsed samples on resume. Never gate quiet or unvoiced speech.
    let i = 0;
    while (i < this.frame.length && this.frame[i] === 0) i++;
    this.quietFrames = i === this.frame.length ? this.quietFrames + 1 : 0;
    if (this.quietFrames > 100) {
      this.skipped += this.frame.length;
      return;
    }
    this.flushSilence();
    this.port.postMessage(this.frame, [this.frame.buffer]);
    this.frame = new Float32Array(640);
  }

  process(inputs) {
    if (this.stopped) return false;
    const input = inputs[0][0];
    if (!input) return true;
    if (sampleRate === 16000) {
      for (let i = 0; i < input.length;) {
        const n = Math.min(input.length - i, this.frame.length - this.offset);
        this.frame.set(n === input.length ? input : input.subarray(i, i + n), this.offset);
        i += n;
        this.offset += n;
        if (this.offset === this.frame.length) this.sendFrame();
      }
      return true;
    }
    // Average the filtered samples in each output interval. Integer weights
    // keep fractional ratios (e.g. 44100/16000) exact across input blocks.
    for (let i = 0; i < input.length; i++) {
      let weight = 16000;
      while (weight >= this.remaining) {
        this.frame[this.offset++] = (this.sum + input[i] * this.remaining) / sampleRate;
        if (this.offset === this.frame.length) this.sendFrame();
        weight -= this.remaining;
        this.remaining = sampleRate;
        this.sum = 0;
      }
      this.sum += input[i] * weight;
      this.remaining -= weight;
    }
    return true;
  }
}

registerProcessor('tiny-pcm', TinyPCM);
