/*
 * Long-running soak: keeps the real extension pipeline alive and samples
 * audio health plus the JS heap. Duration comes from SOAK_MINUTES.
 */
import { chromium } from 'playwright';
import { resolve } from 'node:path';

const minutes = Number(process.env.SOAK_MINUTES ?? '10');
if (!Number.isFinite(minutes) || minutes <= 0) {
  console.error('SOAK_MINUTES must be a positive number');
  process.exit(2);
}

const extension = resolve('..', 'extension');
const context = await chromium.launchPersistentContext('', {
  headless: false,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    '--no-sandbox',
  ],
});

let failed = false;
let samples = 0;
let maxHeap = 0;
let minRms = Number.POSITIVE_INFINITY;
let maxFaults = 0;
let maxOverflow = 0;

try {
  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 20000 });
  }
  const extensionId = new URL(worker.url()).host;

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto(`chrome-extension://${extensionId}/tests/e2e.html?soak=1`);
  await page.click('#start');
  await page.waitForFunction(() => window.__safiSoakReady === true, null, {
    timeout: 30000,
  });

  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');

  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 30_000));
    const snapshot = await page.evaluate(() => {
      if (!window.__safiSoak) {
        return null;
      }
      return {
        ...window.__safiSoak.stats(),
        rms: window.__safiSoak.rms(),
        peak: window.__safiSoak.peak(),
        finite: window.__safiSoak.finite(),
        faultEvent: window.__safiFault ?? null,
      };
    });
    const metrics = await cdp.send('Performance.getMetrics');
    const heap = metrics.metrics.find((entry) => entry.name === 'JSHeapUsedSize');
    const heapBytes = heap ? heap.value : 0;

    samples += 1;
    maxHeap = Math.max(maxHeap, heapBytes);
    maxFaults = Math.max(maxFaults, snapshot?.fault ?? 0);
    maxOverflow = Math.max(maxOverflow, snapshot?.overflow ?? 0);
    minRms = Math.min(minRms, snapshot?.rms ?? 0);

    console.log(
      JSON.stringify({
        sample: samples,
        heap_mb: Number((heapBytes / 1048576).toFixed(2)),
        rms: Number((snapshot?.rms ?? 0).toFixed(4)),
        peak: Number((snapshot?.peak ?? 0).toFixed(4)),
        finite: snapshot?.finite ?? false,
        overflow: snapshot?.overflow ?? 0,
        fault: snapshot?.fault ?? 0,
        fault_event: snapshot?.faultEvent ?? null,
      }),
    );

    if (!snapshot || snapshot.finite !== true) {
      failed = true;
    }
    if (maxFaults > 0 || maxOverflow > 0 || snapshot?.faultEvent !== null) {
      failed = true;
    }
  }

  if (errors.length > 0) {
    failed = true;
  }

  const summary = {
    minutes,
    samples,
    max_heap_mb: Number((maxHeap / 1048576).toFixed(2)),
    min_rms: Number(minRms.toFixed(4)),
    max_faults: maxFaults,
    max_overflow: maxOverflow,
    page_errors: errors.slice(0, 5),
    ok: !failed,
  };
  console.log(`SOAK_SUMMARY ${JSON.stringify(summary)}`);
  if (failed || minRms < 0.005) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await context.close();
}
