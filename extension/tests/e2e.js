/* Extension-page harness: modulates a 440 Hz tone, runs it through the real
 * worklet -> SAB -> worker -> WASM pipeline, and measures the analyser output. */
import { createPipeline } from '../shared/pipeline.js';

window.__safiResult = undefined;

document.getElementById('start').addEventListener('click', async () => {
  let audioContext = null;
  let pipeline = null;
  let oscillator = null;
  let lfo = null;
  try {
    audioContext = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    await audioContext.resume();

    oscillator = audioContext.createOscillator();
    oscillator.type = 'sine';
    oscillator.frequency.value = 440;

    const envelope = audioContext.createGain();
    envelope.gain.value = 0.5;

    lfo = audioContext.createOscillator();
    lfo.frequency.value = 3;
    const lfoDepth = audioContext.createGain();
    lfoDepth.gain.value = 0.5;
    lfo.connect(lfoDepth);
    lfoDepth.connect(envelope.gain);

    oscillator.connect(envelope);
    oscillator.start();
    lfo.start();

    pipeline = await createPipeline({
      audioContext,
      source: envelope,
      channels: 2,
      sampleRate: audioContext.sampleRate,
      workerUrl: '../dsp-worker.js',
      workletUrl: '../worklets/ring-buffer-worklet.js',
      onFault: (code) => {
        window.__safiFault = code;
      },
    });

    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    pipeline.node.connect(analyser);

    await new Promise((resolve) => setTimeout(resolve, 1500));

    const data = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(data);
    let sum = 0.0;
    let peak = 0.0;
    let finite = true;
    for (const value of data) {
      if (!Number.isFinite(value)) {
        finite = false;
      }
      sum += value * value;
      peak = Math.max(peak, Math.abs(value));
    }
    const rms = Math.sqrt(sum / data.length);

    window.__safiResult = {
      ok: finite && rms > 0.005,
      rms,
      peak,
      finite,
      sampleRate: audioContext.sampleRate,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      stats: pipeline.stats(),
      fault: window.__safiFault ?? null,
    };
  } catch (error) {
    window.__safiResult = {
      ok: false,
      error: String(error?.message ?? error),
      code: error?.code ?? null,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
    };
  } finally {
    if (pipeline) {
      pipeline.stop();
    }
    if (oscillator) {
      oscillator.stop();
    }
    if (lfo) {
      lfo.stop();
    }
    if (audioContext) {
      await audioContext.close().catch(() => {});
    }
  }
});
