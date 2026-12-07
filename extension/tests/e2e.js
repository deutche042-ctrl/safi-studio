/* Extension-page harness: center speech-like tone + hard-panned side tone run
 * through the real worklet -> SAB -> worker -> WASM pipeline. Asserts that the
 * side is attenuated and the center survives. */
import { createPipeline } from '../shared/pipeline.js';

window.__safiResult = undefined;

function makeAnalyser(context) {
  const analyser = context.createAnalyser();
  /* 0.68s window: covers a full 3Hz envelope cycle so RMS comparisons are
     not biased by measuring different phases of the modulation. */
  analyser.fftSize = 32768;
  analyser.smoothingTimeConstant = 0;
  return analyser;
}

function readRms(analyser) {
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
  return { rms: Math.sqrt(sum / data.length), peak, finite, data };
}

document.getElementById('start').addEventListener('click', async () => {
  let audioContext = null;
  let pipeline = null;
  const nodes = [];
  const soakMode = new URLSearchParams(window.location.search).get('soak') === '1';
  let keepAlive = false;
  try {
    audioContext = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    await audioContext.resume();

    const merger = audioContext.createChannelMerger(2);

    const centerOsc = audioContext.createOscillator();
    centerOsc.type = 'sine';
    centerOsc.frequency.value = 440;
    const centerHarmonic2 = audioContext.createOscillator();
    centerHarmonic2.type = 'sine';
    centerHarmonic2.frequency.value = 660;
    const harmonicGain2 = audioContext.createGain();
    harmonicGain2.gain.value = 0.4;
    const centerHarmonic3 = audioContext.createOscillator();
    centerHarmonic3.type = 'sine';
    centerHarmonic3.frequency.value = 880;
    const harmonicGain3 = audioContext.createGain();
    harmonicGain3.gain.value = 0.5;
    const centerEnvelope = audioContext.createGain();
    centerEnvelope.gain.value = 0.35;
    centerHarmonic2.connect(harmonicGain2);
    centerHarmonic3.connect(harmonicGain3);
    harmonicGain2.connect(centerEnvelope);
    harmonicGain3.connect(centerEnvelope);
    const lfo = audioContext.createOscillator();
    lfo.frequency.value = 3;
    const lfoDepth = audioContext.createGain();
    lfoDepth.gain.value = 0.35;
    lfo.connect(lfoDepth);
    lfoDepth.connect(centerEnvelope.gain);
    centerOsc.connect(centerEnvelope);
    centerEnvelope.connect(merger, 0, 0);
    centerEnvelope.connect(merger, 0, 1);

    const sideOsc = audioContext.createOscillator();
    sideOsc.type = 'sine';
    sideOsc.frequency.value = 300;
    const sideGain = audioContext.createGain();
    sideGain.gain.value = 0.35;
    const inverter = audioContext.createGain();
    inverter.gain.value = -1;
    sideOsc.connect(sideGain);
    sideGain.connect(merger, 0, 0);
    sideGain.connect(inverter);
    inverter.connect(merger, 0, 1);

    centerOsc.start();
    centerHarmonic2.start();
    centerHarmonic3.start();
    sideOsc.start();
    lfo.start();
    nodes.push(centerOsc, centerHarmonic2, centerHarmonic3, sideOsc, lfo);

    pipeline = await createPipeline({
      audioContext,
      source: merger,
      channels: 2,
      sampleRate: audioContext.sampleRate,
      workerUrl: '../dsp-worker.js',
      workletUrl: '../worklets/ring-buffer-worklet.js',
      onFault: (code) => {
        window.__safiFault = code;
      },
    });

    const splitter = audioContext.createChannelSplitter(2);
    const left = makeAnalyser(audioContext);
    const right = makeAnalyser(audioContext);
    const centerIn = makeAnalyser(audioContext);
    const nodeOut = makeAnalyser(audioContext);
    pipeline.node.connect(splitter);
    pipeline.node.connect(nodeOut);
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    centerEnvelope.connect(centerIn);

    if (soakMode) {
      /* Long-running mode: keep the graph alive and expose live metrics. */
      keepAlive = true;
      window.__safiSoak = {
        stats: () => pipeline.stats(),
        rms: () => readRms(left).rms,
        peak: () => readRms(left).peak,
        finite: () => readRms(left).finite && readRms(right).finite,
      };
      window.__safiSoakReady = true;
      return;
    }

    const waitParam = Number(new URLSearchParams(window.location.search).get('wait') ?? '1500');
    const waitMs = Number.isFinite(waitParam) && waitParam > 0 ? waitParam : 1500;
    await new Promise((resolve) => setTimeout(resolve, waitMs));

    const l = readRms(left);
    const r = readRms(right);
    let midSum = 0.0;
    let sideSum = 0.0;
    for (let i = 0; i < l.data.length; i += 1) {
      const mid = 0.5 * (l.data[i] + r.data[i]);
      const side = 0.5 * (l.data[i] - r.data[i]);
      midSum += mid * mid;
      sideSum += side * side;
    }
    const midRms = Math.sqrt(midSum / l.data.length);
    const sideRms = Math.sqrt(sideSum / l.data.length);
    const centerInRms = readRms(centerIn).rms;
    const nodeRms = readRms(nodeOut).rms;
    const midRatio = centerInRms > 1e-6 ? midRms / centerInRms : 0;

    window.__safiResult = {
      ok: l.finite && r.finite && midRms > 0.05 && sideRms < 0.05 && midRatio > 0.5,
      midRms,
      sideRms,
      centerInRms,
      nodeRms,
      midRatio,
      debug: pipeline.debug(),
      peak: Math.max(l.peak, r.peak),
      finite: l.finite && r.finite,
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
    if (!keepAlive) {
      for (const node of nodes) {
        try {
          node.stop();
        } catch {
          /* already stopped */
        }
      }
      if (pipeline) {
        pipeline.stop();
      }
      if (audioContext) {
        await audioContext.close().catch(() => {});
      }
    }
  }
});
