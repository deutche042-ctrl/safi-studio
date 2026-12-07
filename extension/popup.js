const startButton = document.getElementById('start');
const stopButton = document.getElementById('stop');
const statusText = document.getElementById('status');
const statusDot = document.getElementById('dot');
const detail = document.getElementById('detail');
const strengthInput = document.getElementById('strength');
const strengthValue = document.getElementById('strengthValue');
const diagnosticsButton = document.getElementById('diagnostics');

function message(key, fallback) {
  const value = chrome.i18n.getMessage(key);
  return value || fallback;
}

const uiLanguage = (chrome.i18n.getUILanguage?.() ?? 'ar').toLowerCase();
const isArabic = uiLanguage.startsWith('ar');
document.documentElement.lang = isArabic ? 'ar' : 'en';
document.documentElement.dir = isArabic ? 'rtl' : 'ltr';
for (const element of document.querySelectorAll('[data-i18n]')) {
  const value = chrome.i18n.getMessage(element.dataset.i18n);
  if (value) {
    element.textContent = value;
  }
}

const STATE_LABELS = {
  idle: message('statusIdle', 'جاهز'),
  starting: message('statusStarting', 'بيبدأ…'),
  active: message('statusActive', 'شغال'),
  degraded: message('statusDegraded', 'وضع آمن — الصوت الأصلي'),
  stopping: message('statusStopping', 'بيوقف…'),
  error: message('statusError', 'خطأ'),
};

const ERROR_LABELS = {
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

function render(state, message) {
  const nextState = STATE_LABELS[state] ? state : 'idle';
  statusText.textContent = STATE_LABELS[nextState];
  statusDot.dataset.state = nextState;
  const running = nextState === 'active' || nextState === 'degraded' ||
    nextState === 'starting' || nextState === 'stopping';
  startButton.disabled = running;
  stopButton.disabled = nextState === 'idle';
  if (message) {
    detail.textContent = message;
  }
}

async function send(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch {
    return { ok: false, code: 'E_OFFSCREEN', state: 'error' };
  }
}

async function refresh() {
  const response = await send({ type: 'ping' });
  render(response?.state ?? 'idle');
}

async function loadStrength() {
  const stored = await chrome.storage.local.get('strength');
  const pct = Math.round((Number.isFinite(stored.strength) ? stored.strength : 1) * 100);
  strengthValue.textContent = `${pct}%`;
  strengthInput.value = String(pct);
  await send({ type: 'set', strength: pct / 100 });
}

strengthInput.addEventListener('input', () => {
  strengthValue.textContent = `${strengthInput.value}%`;
});

strengthInput.addEventListener('change', async () => {
  const value = Number(strengthInput.value) / 100;
  await chrome.storage.local.set({ strength: value });
  await send({ type: 'set', strength: value });
});

diagnosticsButton.addEventListener('click', async () => {
  const response = await send({ type: 'diagnostics' });
  const text = JSON.stringify(response?.diagnostics ?? response ?? {}, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    detail.textContent = message('copied', 'اتنسخ التشخيص للحافظة.');
  } catch {
    detail.textContent = text.slice(0, 140);
  }
});

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  render('starting');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !Number.isInteger(tab.id)) {
    render('error', ERROR_LABELS.E_TAB_CLOSED);
    return;
  }

  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  } catch {
    render('error', ERROR_LABELS.E_CAPTURE);
    return;
  }

  const response = await send({ type: 'start', tabId: tab.id, streamId });
  render(response?.state ?? 'idle');
  if (!response?.ok) {
    detail.textContent =
      ERROR_LABELS[response?.code] ?? message('errUnknown', 'فشل غير معروف.');
  } else if (response.mode === 'passthrough') {
    detail.textContent = message(
      'passthroughNote',
      'المحرك جاهز لكن مسار المعالجة غير مفعّل.',
    );
  }
});

stopButton.addEventListener('click', async () => {
  stopButton.disabled = true;
  const response = await send({ type: 'stop' });
  render(response?.state ?? 'idle');
});

void refresh();
void loadStrength();
