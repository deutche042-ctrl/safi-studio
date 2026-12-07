import { chromium } from 'playwright';
import { resolve } from 'node:path';

const extension = resolve('..', 'extension');
const failures = [];

async function runCase({
  lang,
  browserLang,
  mainShot,
  settingsShot,
  expectedPower,
  requireOverride = false,
}) {
  const context = await chromium.launchPersistentContext('', {
    headless: false,
    viewport: { width: 380, height: 620 },
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--no-sandbox',
      `--lang=${browserLang}`,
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
    /* Storage selection deliberately differs from the browser locale, so the
       test proves the explicit language setting overrides the browser. */
    await page.evaluate(
      (language) => chrome.storage.local.set({ language }),
      lang,
    );
    await page.reload();
    await page.waitForFunction(() => window.__safiReady === true, null, {
      timeout: 15000,
    });

    const uiLanguage = await page.evaluate(() => chrome.i18n.getUILanguage());
    const powerText = (await page.textContent('#powerLabel')).trim();
    await page.screenshot({ path: mainShot });

    await page.click('#settingsBtn');
    await page.waitForSelector('#settingsOverlay:not([hidden])');
    await page.screenshot({ path: settingsShot });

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
    const expectedDir = lang === 'ar' ? 'rtl' : 'ltr';
    const localeOk = report.lang === lang && report.dir === expectedDir;
    const textOk = powerText === expectedPower;
    const overrideProven = !uiLanguage.toLowerCase().startsWith(lang);

    console.log(
      JSON.stringify(
        {
          lang,
          browserLang,
          expectedPower,
          powerText,
          uiLanguage,
          localeOk,
          textOk,
          overrideProven,
          requireOverride,
          report,
          blocking,
          errors,
        },
        null,
        2,
      ),
    );

    if (
      blocking.length > 0 ||
      errors.length > 0 ||
      !localeOk ||
      !textOk ||
      (requireOverride && !overrideProven)
    ) {
      failures.push(lang);
    }
  } catch (error) {
    console.error(error);
    failures.push(lang);
  } finally {
    await context.close();
  }
}

await runCase({
  lang: 'ar',
  browserLang: 'en-US',
  mainShot: 'popup-ar.png',
  settingsShot: 'settings-ar.png',
  expectedPower: 'تشغيل',
  requireOverride: true,
});

await runCase({
  lang: 'en',
  browserLang: 'ar',
  mainShot: 'popup.png',
  settingsShot: 'settings.png',
  expectedPower: 'Start',
});

if (failures.length > 0) {
  console.error(`axe failed: ${failures.join(', ')}`);
  process.exitCode = 1;
}
