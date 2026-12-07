const startButton = document.getElementById('start');
const stopButton = document.getElementById('stop');
const statusText = document.getElementById('status');
const statusDot = document.getElementById('dot');
const detail = document.getElementById('detail');
const strengthInput = document.getElementById('strength');
const strengthValue = document.getElementById('strengthValue');
const diagnosticsButton = document.getElementById('diagnostics');

const STATE_LABELS = {
  idle: 'جاهز',
  starting: 'بيبدأ…',
  active: 'شغال',
  degraded: 'وضع آمن — الصوت الأصلي',
  stopping: 'بيوقف…',
  error: 'خطأ',
};

const ERROR_LABELS = {
  E_DRM: 'الصوت محمي (DRM) — الالتقاط غير مسموح.',
  E_NO_AUDIO: 'مفيش صوت في التاب.',
  E_CAPTURE: 'فشل التقاط صوت التاب.',
  E_ENGINE: 'المحرك غير محمّل — رجع الصوت الأصلي.',
  E_OFFSCREEN: 'فشل تشغيل الـoffscreen.',
  E_TAB_CLOSED: 'التاب اتقفل.',
  E_TIMEOUT: 'انتهت مهلة الأمر.',
  E_BUSY: 'فيه جلسة شغالة بالفعل.',
  E_SCHEMA: 'رسالة غير صالحة.',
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
    detail.textContent = 'اتنسخ التشخيص للحافظة.';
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
    detail.textContent = ERROR_LABELS[response?.code] ?? 'فشل غير معروف.';
  } else if (response.mode === 'passthrough') {
    detail.textContent = 'المحرك جاهز؛ مسار المعالجة الكامل هو الخطوة التالية (P3-2).';
  }
});

stopButton.addEventListener('click', async () => {
  stopButton.disabled = true;
  const response = await send({ type: 'stop' });
  render(response?.state ?? 'idle');
});

void refresh();
void loadStrength();
