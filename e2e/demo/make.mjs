/*
 * Promo video factory (WP4). Runs on GitHub Actions only.
 *
 * Renders Arabic title cards and popup screenshots with the browser (so Arabic
 * shaping is correct), then assembles MP4/GIF with ffmpeg. The before/after
 * clip uses the real engine output from the quality job (mix.wav -> wet.wav).
 *
 * Usage (cwd = e2e): node demo/make.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve('..');
const corpusDir = join(ROOT, 'ci', 'eval', 'out');
const extension = join(ROOT, 'extension');
const outDir = join(process.cwd(), 'out');
mkdirSync(outDir, { recursive: true });

const DEMO_CASE = 'speech_with_full_music';

function ff(args) {
  const target = args[args.length - 1];
  console.log('ffmpeg -> ' + target);
  const started = Date.now();
  const result = spawnSync(
    'ffmpeg',
    ['-y', '-hide_banner', '-nostdin', '-loglevel', 'error', ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, encoding: 'utf8' },
  );
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  if (result.error) {
    throw new Error('ffmpeg spawn failed after ' + seconds + 's: ' + result.error.message);
  }
  if (result.signal || result.status !== 0) {
    throw new Error(
      'ffmpeg failed (' + (result.signal ?? result.status) + ') after ' + seconds + 's: '
        + args.join(' ') + '\n' + (result.stderr ?? ''),
    );
  }
  console.log('ffmpeg ok in ' + seconds + 's');
}

async function renderCards(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const cards = [
    { file: 'card-before.png', kicker: 'قبل', title: 'موسيقى + كلام مع بعض', accent: '#d94b4b' },
    { file: 'card-after.png', kicker: 'بعد', title: 'الكلام أوضح… والموسيقى اختفت', accent: '#14b8a6' },
    { file: 'card-promo-1.png', kicker: 'Safi Studio', title: 'افصل الكلام عن الموسيقى', accent: '#14b8a6' },
    { file: 'card-promo-2.png', kicker: 'محلي بالكامل', title: 'بدون شبكة وبدون تيليمتري', accent: '#d99a2b' },
    { file: 'card-promo-3.png', kicker: 'جرّبه الآن', title: 'ثبّته في Chrome و Edge', accent: '#14b8a6' },
  ];
  for (const card of cards) {
    const html = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>'
      + '*{margin:0;padding:0;box-sizing:border-box}'
      + "body{width:1280px;height:720px;display:grid;place-items:center;background:#0f172a;color:#fff;"
      + "font-family:'Noto Sans Arabic','Noto Naskh Arabic','DejaVu Sans',Tahoma,sans-serif}"
      + '.card{text-align:center;padding:48px}'
      + '.kicker{font-size:42px;font-weight:800;color:' + card.accent + '}'
      + '.title{margin-top:24px;font-size:60px;font-weight:800;line-height:1.25}'
      + '.brand{margin-top:44px;font-size:28px;opacity:.65;letter-spacing:2px}'
      + '</style></head><body><div class="card"><div class="kicker">' + card.kicker + '</div>'
      + '<div class="title">' + card.title + '</div><div class="brand">Safi Studio</div></div></body></html>';
    await page.setContent(html, { waitUntil: 'load' });
    await page.screenshot({ path: join(outDir, card.file) });
    console.log('card: ' + card.file);
  }
  await page.close();
}

async function renderUi() {
  const context = await chromium.launchPersistentContext('', {
    headless: false,
    viewport: { width: 380, height: 640 },
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--no-sandbox',
      '--lang=ar',
    ],
  });
  try {
    let worker = context.serviceWorkers()[0];
    if (!worker) {
      worker = await context.waitForEvent('serviceworker', { timeout: 20000 });
    }
    const id = new URL(worker.url()).host;
    const page = await context.newPage();
    await page.goto('chrome-extension://' + id + '/popup.html');
    await page.evaluate(() => chrome.storage.local.set({ language: 'ar' }));
    await page.reload();
    await page.waitForFunction(() => window.__safiReady === true, null, { timeout: 15000 });
    await page.screenshot({ path: join(outDir, 'ui-1.png') });
    try {
      await page.click('#abBtn', { timeout: 3000 });
    } catch {
      /* older popup without the A/B button; keep going */
    }
    await page.screenshot({ path: join(outDir, 'ui-3.png') });
    await page.click('#settingsBtn');
    await page.waitForSelector('#settingsOverlay:not([hidden])');
    await page.screenshot({ path: join(outDir, 'ui-2.png') });
    console.log('ui: 3 shots');
  } finally {
    await context.close();
  }
}

function padSlides(names) {
  for (const name of names) {
    ff([
      '-i', join(outDir, name + '.png'),
      '-vf',
      'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=0x0f172a',
      join(outDir, name + '-p.png'),
    ]);
  }
}

function slideshow(listName, names, durations, outFile) {
  let text = '';
  names.forEach((name, i) => {
    text += "file '" + name + "-p.png'\nduration " + (durations[i] ?? 3) + '\n';
  });
  text += "file '" + names[names.length - 1] + "-p.png'\n";
  writeFileSync(join(outDir, listName), text);
  ff([
    '-f', 'concat', '-safe', '0', '-i', join(outDir, listName),
    '-vf', 'fps=30,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    join(outDir, outFile),
  ]);
}

function buildVideos() {
  const mix = join(corpusDir, DEMO_CASE, 'mix.wav');
  const wet = join(corpusDir, DEMO_CASE, 'wet.wav');

  /* Before/after audio: 4 s of the mixture, a beat, then 4 s of the engine. */
  ff([
    '-i', mix, '-i', wet,
    '-filter_complex',
    '[0:a]atrim=2:6,asetpts=N/SR/TB[a0];[1:a]atrim=2:6,asetpts=N/SR/TB[a1];'
      + 'anullsrc=r=48000:cl=stereo:d=0.6[sil];[a0][sil][a1]concat=n=3:v=0:a=1[a]',
    '-map', '[a]', '-ar', '48000', '-ac', '2', join(outDir, 'ba.wav'),
  ]);

  ff([
    '-f', 'lavfi', '-i', 'color=c=0x0f172a:s=1280x720:r=30',
    '-i', join(outDir, 'ba.wav'),
    '-i', join(outDir, 'card-before.png'),
    '-i', join(outDir, 'card-after.png'),
    '-filter_complex',
    '[1:a]showwaves=s=1280x300:mode=cline:colors=0x14b8a6:rate=30,format=rgba[w];'
      + '[1:a]anull[aout];'
      + '[0:v][w]overlay=0:300[v0];'
      + "[v0][2:v]overlay=enable='between(t,0,4)':x=0:y=0[v1];"
      + "[v1][3:v]overlay=enable='between(t,4.6,30)':x=0:y=0,format=yuv420p[v]",
    '-map', '[v]', '-map', '[aout]', '-shortest',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-c:a', 'aac', '-b:a', '128k',
    join(outDir, 'demo-before-after.mp4'),
  ]);

  padSlides(['ui-1', 'ui-2', 'ui-3']);
  slideshow('ui-list.txt', ['ui-1', 'ui-2', 'ui-3'], [2.6, 2.6, 2.6], 'demo-ui.mp4');

  slideshow('promo-list.txt', ['card-promo-1', 'card-promo-2', 'card-promo-3'],
    [3.2, 3.2, 3.6], 'promo.mp4');

  ff([
    '-i', join(outDir, 'demo-before-after.mp4'),
    '-vf',
    'fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse',
    '-loop', '0', join(outDir, 'demo-before-after.gif'),
  ]);
  ff([
    '-i', join(outDir, 'promo.mp4'),
    '-vf',
    'fps=12,scale=560:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse',
    '-loop', '0', join(outDir, 'promo.gif'),
  ]);
}

const browser = await chromium.launch({ args: ['--no-sandbox'] });
try {
  await renderCards(browser);
} finally {
  await browser.close();
}
await renderUi();
buildVideos();
console.log('demo videos written to ' + outDir);
