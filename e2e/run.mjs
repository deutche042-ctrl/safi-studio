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

try {
  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 20000 });
  }
  const extensionId = new URL(worker.url()).host;
  console.log(`extension id: ${extensionId}`);

  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  await page.goto(`chrome-extension://${extensionId}/tests/e2e.html`);
  await page.click('#start');
  await page.waitForFunction(() => window.__safiResult !== undefined, null, {
    timeout: 30000,
  });

  const result = await page.evaluate(() => window.__safiResult);
  console.log(JSON.stringify({ result, consoleErrors }, null, 2));

  if (!result?.ok) {
    console.error('E2E failed');
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await context.close();
}
