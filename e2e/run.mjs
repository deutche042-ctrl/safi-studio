import { chromium } from 'playwright';
import { resolve } from 'node:path';

const extension = resolve('..', 'extension');
const context = await chromium.launchPersistentContext('', {
  headless: false,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    '--no-sandbox',
  ],
});

async function runOnce(extensionId, throttleRate) {
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  let cdp = null;
  if (throttleRate > 0) {
    cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttleRate });
  }

  await page.goto(`chrome-extension://${extensionId}/tests/e2e.html?wait=5000`);
  await page.click('#start');
  await page.waitForFunction(() => window.__safiResult !== undefined, null, {
    timeout: 60000,
  });
  const result = await page.evaluate(() => window.__safiResult);
  if (cdp) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
  await page.close();
  return { result, consoleErrors, pageErrors };
}

try {
  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 20000 });
  }
  const extensionId = new URL(worker.url()).host;
  console.log(`extension id: ${extensionId}`);

  const normal = await runOnce(extensionId, 0);
  const throttled = await runOnce(extensionId, 4);

  const pageErrors = [...normal.pageErrors, ...throttled.pageErrors];
  const report = {
    normal: normal.result,
    throttled: throttled.result,
    pageErrors,
    consoleErrors: [...normal.consoleErrors, ...throttled.consoleErrors],
  };
  console.log(JSON.stringify(report, null, 2));

  /* Separation is asserted in the normal run. Under 4x CPU throttling the
     two per-channel analyser reads are not time-aligned, so only stability
     and the presence of audio are asserted there. */
  const throttledOk =
    throttled.result?.finite === true &&
    (throttled.result?.stats?.overflow ?? 1) === 0 &&
    (throttled.result?.midRms ?? 0) > 0.05;

  const ok =
    normal.result?.ok === true &&
    throttledOk &&
    pageErrors.length === 0;

  if (!ok) {
    console.error('E2E failed');
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await context.close();
}
