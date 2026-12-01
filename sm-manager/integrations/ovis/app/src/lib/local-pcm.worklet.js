// The audio thread averages the native microphone samples into 16 kHz mono PCM.
// Fractional input samples carry across render blocks (including 44.1 kHz).
class DictationPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.remaining = this.ratio;
    this.sum = 0;
    this.packet = new Int16Array(5120);
    this.count = 0;
    this.energy = 0;
    this.done = false;
    this.port.onmessage = () => {
      this.done = true;
      this.emit();
      this.port.postMessage("flushed");
    };
  }

  emit() {
    if (!this.count) return;
    const pcm = this.packet.slice(0, this.count);
    this.port.postMessage({ pcm, rms: Math.sqrt(this.energy / this.count) }, [pcm.buffer]);
    this.count = 0;
    this.energy = 0;
  }

  process(inputs) {
    if (this.done) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      let left = 1;
      while (left > 1e-8) {
        const used = Math.min(left, this.remaining);
        this.sum += sample * used;
        left -= used;
        this.remaining -= used;
        if (this.remaining < 1e-8) {
          const value = Math.max(-1, Math.min(1, this.sum / this.ratio));
          this.packet[this.count++] = Math.round(value * (value < 0 ? 32768 : 32767));
          this.energy += value * value;
          this.sum = 0;
          this.remaining = this.ratio;
          if (this.count === this.packet.length) this.emit();
        }
      }
    }
    return true;
  }
}
registerProcessor("agents-dictation-pcm", DictationPCM);
