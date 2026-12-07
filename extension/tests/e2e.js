/* Extension-page harness: center speech-like tone + hard-panned side tone run
 * through the real worklet -> SAB -> worker -> WASM pipeline. Separation is
 * measured by meters inside the worklet (audio-thread, time-aligned). */
import { createPipeline } from '../shared/pipeline.js';

window.__safiResult = undefined;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    centerEnvelope.gain.value = 0.0;
    /* Speech-like gate: 200 ms bursts with pauses, so the long-term median
       (the music-bed estimate) stays low and speech is preserved. */
    {
      const start = audioContext.currentTime;
      for (let t = 0; t < 16; t += 0.5) {
        centerEnvelope.gain.setValueAtTime(0.6, start + t);
        centerEnvelope.gain.setValueAtTime(0.0, start + t + 0.2);
      }
    }
    centerHarmonic2.connect(harmonicGain2);
    centerHarmonic3.connect(harmonicGain3);
    harmonicGain2.connect(centerEnvelope);
    harmonicGain3.connect(centerEnvelope);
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
    nodes.push(centerOsc, centerHarmonic2, centerHarmonic3, sideOsc);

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

    if (soakMode) {
      /* Long-running mode: keep the graph alive and expose live metrics. */
      keepAlive = true;
      window.__safiSoak = {
        stats: () => pipeline.stats(),
        rms: () => pipeline.meters()?.midRms ?? 0,
        peak: () => pipeline.meters()?.peak ?? 0,
        finite: () => {
          const meters = pipeline.meters();
          return Boolean(
            meters &&
              Number.isFinite(meters.midRms) &&
              Number.isFinite(meters.sideRms) &&
              Number.isFinite(meters.peak),
          );
        },
      };
      window.__safiSoakReady = true;
      return;
    }

    const waitParam = Number(new URLSearchParams(window.location.search).get('wait') ?? '1500');
    const waitMs = Number.isFinite(waitParam) && waitParam > 0 ? waitParam : 1500;
    await sleep(waitMs);

    let meters = null;
    for (let attempt = 0; attempt < 20 && !meters; attempt += 1) {
      meters = pipeline.meters();
      if (!meters) {
        await sleep(250);
      }
    }

    const midRms = meters?.midRms ?? 0;
    const sideRms = meters?.sideRms ?? 0;
    const centerInRms = meters?.inRms ?? 0;
    const peak = meters?.peak ?? 0;
    const finite =
      Boolean(meters) &&
      [midRms, sideRms, centerInRms, peak].every((value) => Number.isFinite(value));
    /* Input is the current quantum while mid output is delayed by the engine
       latency (~1024 frames). Over 1s windows this is a loudness proxy, not a
       sample-aligned transfer ratio. */
    const midRatio = centerInRms > 1e-6 ? midRms / centerInRms : 0;
    const fault = window.__safiFault ?? null;
    const stats = pipeline.stats();

    window.__safiResult = {
      ok:
        finite &&
        fault === null &&
        stats.fault === 0 &&
        midRms > 0.05 &&
        sideRms < 0.05 &&
        midRatio > 0.5,
      midRms,
      sideRms,
      centerInRms,
      midRatio,
      debug: pipeline.debug(),
      peak,
      finite,
      sampleRate: audioContext.sampleRate,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      stats,
      fault,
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
