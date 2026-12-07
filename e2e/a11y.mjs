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
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));

  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.waitForSelector('#powerBtn');
  await page.screenshot({ path: 'popup.png' });

  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'axe.min.js';
        script.onload = resolve;
        script.onerror = () => reject(new Error('axe load failed'));
        document.head.appendChild(script);
      }),
  );

  const report = await page.evaluate(async () => {
    const results = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
    });
    return {
      violations: results.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.length,
        help: violation.help,
      })),
    };
  });

  const blocking = report.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  );
  console.log(JSON.stringify({ violations: report.violations, blocking, errors }, null, 2));
  if (blocking.length > 0 || errors.length > 0) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await context.close();
}
