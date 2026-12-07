const $ = (id) => document.getElementById(id);

const powerButton = $('powerBtn');
const powerLabel = $('powerLabel');
const tabTitle = $('tabTitle');
const vizLabel = $('vizLabel');
const canvas = $('visualizer');
const strengthInput = $('strength');
const strengthValue = $('strengthValue');
const errorToast = $('errorToast');
const errorMsg = $('errorMsg');
const loadingOverlay = $('loadingOverlay');
const progressBar = $('progressBar');
const settingsOverlay = $('settingsOverlay');
const animationToggle = $('animationToggle');
const duckingSeg = $('duckingSeg');
const musicPreserveSeg = $('musicPreserveSeg');
const languageSeg = $('languageSeg');
const toast = $('toast');
const profileButtons = Array.from(document.querySelectorAll('[data-profile]'));
const abBtn = $('abBtn');
const abLabel = $('abLabel');
const removedValue = $('removedValue');
const removedFill = $('removedFill');
const removedBar = $('removedBar');
const modeDesc = $('modeDesc');

const MODE_DESC_KEYS = ['modeBalancedDesc', 'modeStrongDesc', 'modeNaturalDesc'];

let MESSAGES = {};

function message(key, fallback) {
  const entry = MESSAGES[key];
  if (entry?.message) {
    return entry.message;
  }
  const value = chrome.i18n.getMessage(key);
  return value || fallback;
}

let STATE_LABELS = {};
let ERROR_LABELS = {};

function applyLocale(lang) {
  const direction = lang === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.lang = lang;
  document.documentElement.dir = direction;

  for (const element of document.querySelectorAll('[data-i18n]')) {
    const value = message(element.dataset.i18n, element.textContent);
    if (value) {
      element.textContent = value;
    }
  }
  for (const element of document.querySelectorAll('[data-i18n-aria-label]')) {
    const value = message(
      element.dataset.i18nAriaLabel,
      element.getAttribute('aria-label') ?? '',
    );
    if (value) {
      element.setAttribute('aria-label', value);
    }
  }

  STATE_LABELS = {
    idle: message('statusIdle', 'جاهز'),
    starting: message('statusStarting', 'بيبدأ…'),
    active: message('statusActive', 'شغال'),
    degraded: message('statusDegraded', 'وضع آمن — الصوت الأصلي'),
    stopping: message('statusStopping', 'بيوقف…'),
    error: message('statusError', 'خطأ'),
  };

  ERROR_LABELS = {
    E_DRM: message('errDrm', 'الصوت محمي (DRM) — الالتقاط غير مسموح.'),
    E_NO_AUDIO: message('errNoAudio', 'مفيش صوت في التاب.'),
    E_CAPTURE: message('errCapture', 'فشل التقاط صوت التاب.'),
    E_ENGINE: message('errEngine', 'المحرك غير محمّل — رجع الصوت الأصلي.'),
    E_OFFSCREEN: message('errOffscreen', 'فشل تشغيل الـoffscreen.'),
    E_TAB_CLOSED: message('errTabClosed', 'التاب اتقفل.'),
    E_TIMEOUT: message('errTimeout', 'انتهت مهلة الأمر.'),
    E_BUSY: message('errBusy', 'فيه جلسة شغالة بالفعل.'),
    E_SCHEMA: message('errSchema', 'رسالة غير صالحة.'),
    E_MEMORY: message('errMemory', 'الذاكرة فوق الحد — رجع الصوت الأصلي.'),
  };

  powerLabel.textContent = isRunning(currentState)
    ? message('powerOff', 'إيقاف')
    : message('powerOn', 'تشغيل');
}

async function loadMessages(lang) {
  try {
    const response = await fetch(
      chrome.runtime.getURL(`_locales/${lang}/messages.json`),
    );
    MESSAGES = response.ok ? await response.json() : {};
  } catch {
    MESSAGES = {};
  }
}

function resolveLanguage() {
  if (settings.language === 'ar' || settings.language === 'en') {
    return settings.language;
  }
  const ui = (chrome.i18n.getUILanguage?.() ?? 'ar').toLowerCase();
  return ui.startsWith('ar') ? 'ar' : 'en';
}

const settings = {
  strength: 1,
  profile: 0,
  ducking: 1.0,
  musicPreserve: 0.0,
  animation: true,
  language: 'ar',
};

let currentState = 'idle';
let vizFrame = 0;
let loadingTimer = null;
let progressTimer = null;
let abBypass = false;
let meterTimer = null;

function isRunning(state) {
  return state === 'active' || state === 'degraded';
}

function showError(text) {
  if (!text) {
    errorToast.hidden = true;
    return;
  }
  errorMsg.textContent = text;
  errorToast.hidden = false;
}

function showToast(text, isError = false) {
  toast.textContent = text;
  toast.classList.toggle('error', isError);
  toast.hidden = false;
  setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}

function stopVisualizer() {
  if (vizFrame) {
    cancelAnimationFrame(vizFrame);
    vizFrame = 0;
  }
}

function drawBars(active, t) {
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);

  const bars = 30;
  const gap = 3;
  const barWidth = (width - gap * (bars - 1)) / bars;

  ctx.strokeStyle = 'rgba(17,17,17,0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  ctx.stroke();

  if (!active) {
    /* Idle: a calm wave instead of a row of dots. */
    ctx.strokeStyle = 'rgba(20, 184, 166, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 2) {
      const y = height / 2 + Math.sin(x / 24) * 6 + Math.sin(x / 11) * 2.2;
      if (x === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    return;
  }

  ctx.fillStyle = '#14b8a6';
  for (let i = 0; i < bars; ++i) {
    const wave = Math.sin(t * 2.2 + i * 0.55) * 0.5 + 0.5;
    const wave2 = Math.sin(t * 1.1 + i * 0.21) * 0.5 + 0.5;
    const level = active ? 0.18 + 0.78 * (wave * 0.65 + wave2 * 0.35) : 0.12;
    const barHeight = Math.max(3, level * (height - 8));
    const x = i * (barWidth + gap);
    const y = (height - barHeight) / 2;
    ctx.beginPath();
    const radius = Math.min(barWidth / 2, 2.5);
    ctx.roundRect(x, y, barWidth, barHeight, radius);
    ctx.fill();
  }
}

function animateVisualizer(active) {
  stopVisualizer();
  if (!settings.animation) {
    drawBars(false, 0);
    return;
  }
  const start = performance.now();
  const tick = (now) => {
    drawBars(active, (now - start) / 1000);
    if (active) {
      vizFrame = requestAnimationFrame(tick);
    } else {
      vizFrame = 0;
    }
  };
  if (active) {
    vizFrame = requestAnimationFrame(tick);
  } else {
    drawBars(false, 0);
  }
}

function showLoading(show) {
  if (loadingTimer) {
    clearTimeout(loadingTimer);
    loadingTimer = null;
  }
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
  if (!show || !settings.animation) {
    loadingOverlay.hidden = true;
    return;
  }
  progressBar.style.width = '8%';
  loadingOverlay.hidden = false;
  let progress = 8;
  progressTimer = setInterval(() => {
    progress = Math.min(92, progress + 9);
    progressBar.style.width = `${progress}%`;
  }, 120);
}

function finishLoading() {
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
  if (!loadingOverlay.hidden) {
    progressBar.style.width = '100%';
    loadingTimer = setTimeout(() => {
      loadingOverlay.hidden = true;
    }, 220);
  }
}

function render(state, errorText) {
  currentState = state;
  const running = isRunning(state);
  const busy = state === 'starting' || state === 'stopping';

  powerButton.classList.toggle('running', running);
  powerButton.setAttribute('aria-pressed', running ? 'true' : 'false');
  powerButton.disabled = busy;
  powerLabel.textContent = running
    ? message('powerOff', 'إيقاف')
    : message('powerOn', 'تشغيل');

  if (state === 'starting') {
    vizLabel.textContent = message('visualizerActive', 'بيفصل…');
    showLoading(true);
  } else if (state === 'active') {
    vizLabel.textContent = message('visualizerActive', 'بيفصل…');
    finishLoading();
  } else if (state === 'degraded') {
    vizLabel.textContent = STATE_LABELS.degraded;
    finishLoading();
  } else if (state === 'error') {
    vizLabel.textContent = STATE_LABELS.error;
    finishLoading();
  } else {
    vizLabel.textContent = STATE_LABELS[state] ?? message('visualizerIdle', 'جاهز');
    finishLoading();
  }

  if (running) {
    if (!meterTimer) {
      meterTimer = setInterval(() => {
        void pollMeter();
      }, 1000);
      void pollMeter();
    }
  } else {
    stopMeterPolling();
    resetMeter();
  }

  animateVisualizer(running || state === 'starting');
  showError(errorText ? ERROR_LABELS[errorText] ?? message('errUnknown', 'فشل غير معروف.') : '');
}

async function send(payload) {
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch {
    return { ok: false, code: 'E_OFFSCREEN', state: 'error' };
  }
}

async function refresh() {
  const response = await send({ type: 'ping' });
  render(response?.state ?? 'idle');
}

async function startFlow() {
  showError('');
  render('starting');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !Number.isInteger(tab.id)) {
    render('error', 'E_TAB_CLOSED');
    return;
  }

  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  } catch {
    render('error', 'E_CAPTURE');
    return;
  }

  const response = await send({ type: 'start', tabId: tab.id, streamId });
  if (!response?.ok) {
    render(response?.state ?? 'error', response?.code ?? 'E_ENGINE');
    return;
  }
  render(response.state ?? 'active');
  if (response.mode === 'passthrough') {
    showToast(message('passthroughNote', 'المحرك جاهز لكن مسار المعالجة غير مفعّل.'), true);
  }
}

async function stopFlow() {
  render('stopping');
  const response = await send({ type: 'stop' });
  render(response?.state ?? 'idle');
}

powerButton.addEventListener('click', () => {
  if (isRunning(currentState) || currentState === 'degraded') {
    void stopFlow();
  } else if (currentState !== 'starting' && currentState !== 'stopping') {
    void startFlow();
  }
});

/* ----- settings ----- */

async function pushSettings() {
  await send({
    type: 'set',
    strength: abBypass ? 0 : settings.strength,
    profile: settings.profile,
    ducking: settings.ducking,
    musicPreserve: settings.musicPreserve,
  });
}

function updateMeter(percent) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  removedValue.textContent = value + '%';
  removedFill.style.width = value + '%';
  removedBar.setAttribute('aria-valuenow', String(value));
}

function resetMeter() {
  updateMeter(0);
}

function stopMeterPolling() {
  if (meterTimer) {
    clearInterval(meterTimer);
    meterTimer = null;
  }
}

async function pollMeter() {
  const response = await send({ type: 'diagnostics' });
  const meters = response?.diagnostics?.offscreen?.meters;
  if (!meters) {
    return;
  }
  const inRms = Number(meters.inRms) || 0;
  const midRms = Number(meters.midRms) || 0;
  const removed = inRms > 1e-6 ? 1 - midRms / inRms : 0;
  updateMeter(removed * 100);
}

function applyAbState() {
  abBtn.setAttribute('aria-pressed', abBypass ? 'true' : 'false');
  abLabel.textContent = abBypass
    ? message('abOriginal', 'الأصلي')
    : message('abCompare', 'مقارنة A/B');
}

async function persistSettings() {
  await chrome.storage.local.set({
    strength: settings.strength,
    profile: settings.profile,
    ducking: settings.ducking,
    musicPreserve: settings.musicPreserve,
    animation: settings.animation,
  });
}

function applySettingsToUi() {
  strengthInput.value = String(Math.round(settings.strength * 100));
  strengthValue.textContent = `${Math.round(settings.strength * 100)}%`;

  for (const button of profileButtons) {
    const active = Number(button.dataset.profile) === settings.profile;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const button of duckingSeg.querySelectorAll('button')) {
    const active = Math.abs(Number(button.dataset.ducking) - settings.ducking) < 0.01;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const button of musicPreserveSeg.querySelectorAll('button')) {
    const active = Math.abs(Number(button.dataset.preserve) - settings.musicPreserve) < 0.01;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const button of languageSeg.querySelectorAll('button')) {
    const active = button.dataset.lang === settings.language;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  animationToggle.setAttribute('aria-checked', settings.animation ? 'true' : 'false');
  if (!settings.animation) {
    loadingOverlay.hidden = true;
  }

  const descKey = MODE_DESC_KEYS[settings.profile] ?? MODE_DESC_KEYS[0];
  modeDesc.setAttribute('data-i18n', descKey);
  modeDesc.textContent = message(descKey, modeDesc.textContent);
  applyAbState();
}

async function loadSettings() {
  const stored = await chrome.storage.local.get({
    strength: 1,
    profile: 0,
    ducking: 1.0,
    musicPreserve: 0.0,
    animation: true,
  });
  settings.strength = Number.isFinite(stored.strength) ? stored.strength : 1;
  settings.profile = [0, 1, 2].includes(Number(stored.profile)) ? Number(stored.profile) : 0;
  settings.ducking = Number.isFinite(stored.ducking) ? Number(stored.ducking) : 1.0;
  settings.musicPreserve = Number.isFinite(stored.musicPreserve)
    ? Math.max(0, Math.min(1, stored.musicPreserve))
    : 0.0;
  settings.animation = stored.animation !== false;
  applySettingsToUi();
  await pushSettings();
}

strengthInput.addEventListener('input', () => {
  strengthValue.textContent = `${strengthInput.value}%`;
});

strengthInput.addEventListener('change', () => {
  settings.strength = Number(strengthInput.value) / 100;
  void persistSettings();
  void pushSettings();
});

for (const button of profileButtons) {
  button.addEventListener('click', () => {
    settings.profile = Number(button.dataset.profile);
    applySettingsToUi();
    void persistSettings();
    void pushSettings();
  });
}

abBtn.addEventListener('click', () => {
  abBypass = !abBypass;
  applyAbState();
  if (isRunning(currentState) || currentState === 'degraded' || currentState === 'starting') {
    void pushSettings();
  }
});

languageSeg.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-lang]');
  if (!button) {
    return;
  }
  settings.language = button.dataset.lang;
  await chrome.storage.local.set({ language: settings.language });
  window.location.reload();
});

duckingSeg.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-ducking]');
  if (!button) {
    return;
  }
  settings.ducking = Number(button.dataset.ducking);
  applySettingsToUi();
  void persistSettings();
  void pushSettings();
});

musicPreserveSeg.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-preserve]');
  if (!button) {
    return;
  }
  settings.musicPreserve = Number(button.dataset.preserve);
  applySettingsToUi();
  void persistSettings();
  void pushSettings();
});

animationToggle.addEventListener('click', () => {
  settings.animation = !settings.animation;
  applySettingsToUi();
  void persistSettings();
  if (!settings.animation) {
    stopVisualizer();
    drawBars(false, 0);
  } else {
    animateVisualizer(isRunning(currentState));
  }
});

$('settingsBtn').addEventListener('click', () => {
  settingsOverlay.hidden = false;
});

$('settingsClose').addEventListener('click', () => {
  settingsOverlay.hidden = true;
});

settingsOverlay.addEventListener('click', (event) => {
  if (event.target === settingsOverlay) {
    settingsOverlay.hidden = true;
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    settingsOverlay.hidden = true;
  }
});

$('diagnostics').addEventListener('click', async () => {
  const response = await send({ type: 'diagnostics' });
  const text = JSON.stringify(response?.diagnostics ?? response ?? {}, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    showToast(message('copied', 'اتنسخ التشخيص للحافظة.'));
  } catch {
    showToast(message('errUnknown', 'فشل غير معروف.'), true);
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopVisualizer();
  } else if (settings.animation) {
    animateVisualizer(isRunning(currentState) || currentState === 'starting');
  }
});

async function init() {
  const storedLanguage = await chrome.storage.local.get({ language: 'ar' });
  settings.language = ['ar', 'en', 'auto'].includes(storedLanguage.language)
    ? storedLanguage.language
    : 'ar';
  await loadMessages(resolveLanguage());
  applyLocale(resolveLanguage());

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.title) {
    tabTitle.textContent = tab.title;
  } else {
    tabTitle.textContent = message('tabLoading', 'بيقرأ التاب…');
  }
  await loadSettings();
  await refresh();
  drawBars(false, 0);
  window.__safiReady = true;
}

void init();
