import { chromium } from 'playwright';
import { resolve } from 'node:path';

const extension = resolve('..', 'extension');
const failures = [];

async function runLocale(locale, screenshot) {
  const context = await chromium.launchPersistentContext('', {
    headless: false,
    viewport: { width: 380, height: 560 },
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--no-sandbox',
      `--lang=${locale}`,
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
    if (locale.startsWith('en')) {
      await page.evaluate(() => chrome.storage.local.set({ language: 'en' }));
      await page.reload();
      await page.waitForSelector('#powerBtn');
    }
    await page.screenshot({ path: screenshot });

    await page.evaluate(
      () =>
        new Promise((resolveLoad, rejectLoad) => {
          const script = document.createElement('script');
          script.src = 'axe.min.js';
          script.onload = resolveLoad;
          script.onerror = () => rejectLoad(new Error('axe load failed'));
          document.head.appendChild(script);
        }),
    );

    const report = await page.evaluate(async () => {
      const results = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
      });
      return {
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        violations: results.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          nodes: violation.nodes.length,
        })),
      };
    });

    const blocking = report.violations.filter(
      (violation) => violation.impact === 'serious' || violation.impact === 'critical',
    );
    console.log(JSON.stringify({ locale, report, blocking, errors }, null, 2));
    if (blocking.length > 0 || errors.length > 0) {
      failures.push(locale);
    }
  } catch (error) {
    console.error(error);
    failures.push(locale);
  } finally {
    await context.close();
  }
}

await runLocale('ar', 'popup-ar.png');
await runLocale('en-US', 'popup.png');

if (failures.length > 0) {
  console.error(`axe failed: ${failures.join(', ')}`);
  process.exitCode = 1;
}
