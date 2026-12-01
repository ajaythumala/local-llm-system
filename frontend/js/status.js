// Backend status
// Top-right status pills, the model list from the backend, and the "Switching to…" popup.

// ---- "Switching to…" popup and the top-right status ----
var switchingEl = document.getElementById('switching');
var streamSwitch = null; // label of a switch a running reply is waiting on
var pollSwitch = null;   // label of a load the backend reports (e.g. at startup)
function updateSwitching() {
  var label = streamSwitch || pollSwitch;
  switchingEl.classList.toggle('hidden', !label);
  if (label) switchingEl.querySelector('.title').textContent = 'Switching to ' + label + '…';
}
function showSwitch(label) { streamSwitch = label; updateSwitching(); }
function hideSwitch() { streamSwitch = null; updateSwitching(); }

var backendPill = document.getElementById('backend-pill');
var modelPill = document.getElementById('model-pill');
function setPill(pill, cls, html) {
  pill.className = 'pill ' + cls;
  pill.querySelector('.txt').innerHTML = html;
  // The Status button's dot sums up both: red if the backend is down,
  // amber while a model loads, green when a model is ready
  var state = backendPill.classList.contains('down') ? 'down'
    : modelPill.classList.contains('busy') ? 'busy'
    : modelPill.classList.contains('up') ? 'up' : '';
  document.getElementById('status-btn').className = 'pill ' + state;
}
document.getElementById('status-btn').addEventListener('click', function () {
  document.getElementById('status-pop').classList.toggle('hidden');
});
document.addEventListener('pointerdown', function (e) {
  if (!e.target.closest('#status-wrap')) document.getElementById('status-pop').classList.add('hidden');
});
async function pollStatus() {
  try {
    var res = await fetch(API_BASE + '/api/models', { cache: 'no-store' });
    var st = await res.json();
    setPill(backendPill, 'up', 'Backend running');
    updateModelList(st.models);
    setDefaultSystem(st.default_system);
    if (st.loading_label) {
      setPill(modelPill, 'busy', 'Loading ' + st.loading_label + '…');
    } else if (st.loaded_label) {
      setPill(modelPill, 'up', 'Model: ' + st.loaded_label);
    } else {
      setPill(modelPill, '', 'Model: <span class="muted">none loaded</span>');
    }
    pollSwitch = st.loading_label || null;
  } catch (e) {
    setPill(backendPill, 'down', 'Backend offline');
    setPill(modelPill, '', 'Model: <span class="muted">unknown</span>');
    pollSwitch = null;
  }
  updateSwitching();
}
pollStatus();
setInterval(pollStatus, 2000);

// ---- A window for editing one prompt (used by the top-right buttons and a box's Edit) ----
// opts: title, sub, text, builtin (for "Reset to original"), resetLabel,
// onSave(value) -> promise (throw to keep the window open), extra: { label, onClick(value) }
function openPromptWindow(opts) {
  var backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop prompt-editor';
  backdrop.innerHTML =
    '<div class="modal">' +
      '<div class="modal-head"><span class="modal-title"></span>' +
      '<span class="modal-size"></span>' +
      '<span class="close" title="Close">' + X_ICON + '</span></div>' +
      '<textarea spellcheck="false"></textarea>' +
      '<div class="confirm-actions">' +
        '<button class="reset"></button>' +
        '<button class="cancel">Cancel</button><button class="ok save">Save</button>' +
      '</div>' +
    '</div>';
  backdrop.querySelector('.modal-title').textContent = opts.title;
  backdrop.querySelector('.modal-size').textContent = opts.sub || '';
  var reset = backdrop.querySelector('.reset');
  reset.textContent = opts.resetLabel || 'Reset to original';
  var text = backdrop.querySelector('textarea');
  text.value = opts.text;
  document.body.appendChild(backdrop);
  text.focus();

  function close() {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  }
  async function save() {
    try {
      await opts.onSave(text.value);
      close();
      return true;
    } catch (e) {
      alert("Couldn't save: the backend is offline.");
      return false;
    }
  }
  if (opts.extra) {
    var extra = document.createElement('button');
    extra.className = 'ok';
    extra.textContent = opts.extra.label;
    backdrop.querySelector('.confirm-actions').appendChild(extra);
    backdrop.querySelector('.save').className = 'cancel save'; // the extra one is the main button
    extra.addEventListener('click', async function () {
      if (await save()) opts.extra.onClick(text.value);
    });
  }
  backdrop.querySelector('.close').addEventListener('click', close);
  backdrop.querySelector('.cancel').addEventListener('click', close);
  backdrop.querySelector('.save').addEventListener('click', save);
  reset.addEventListener('click', function () { text.value = opts.builtin; text.focus(); });
  backdrop.addEventListener('pointerdown', function (e) { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey, true);
}

async function getJson(path) {
  try {
    return await (await fetch(API_BASE + path)).json();
  } catch (e) {
    alert("Can't reach the backend. Start it with backend/run.sh");
    return null;
  }
}
async function putJson(path, body) {
  var res = await fetch(API_BASE + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error('Backend error ' + res.status);
  return res.json();
}

// "Default General Instructions": what new trees start with
async function openDefaultPromptWindow() {
  var data = await getJson('/api/default-system');
  if (!data) return;
  openPromptWindow({
    title: 'Default General Instructions',
    sub: 'New trees start with this. Trees you already have keep their own.',
    text: data.text,
    builtin: data.builtin,
    onSave: async function (value) {
      // Same as the original: store nothing, so it keeps following config.py
      defaultSystem = (await putJson('/api/default-system',
        { text: value === data.builtin ? null : value })).text;
    }
  });
}
document.getElementById('prompt-btn').addEventListener('click', openDefaultPromptWindow);

// "Default Consolidation Prompt": what a box's Consolidate button uses,
// unless that box has its own (from its Edit button)
var consolidateDefault = null;
async function loadConsolidateDefault() {
  try {
    var data = await (await fetch(API_BASE + '/api/consolidate-prompt')).json();
    consolidateDefault = data.text;
    return data;
  } catch (e) {
    return null;
  }
}
loadConsolidateDefault();
async function openConsolidatePromptWindow() {
  var data = await getJson('/api/consolidate-prompt');
  if (!data) return;
  openPromptWindow({
    title: 'Default Consolidation Prompt',
    sub: 'Consolidate uses this, unless a box has its own (set from its Edit button).',
    text: data.text,
    builtin: data.builtin,
    onSave: async function (value) {
      consolidateDefault = (await putJson('/api/consolidate-prompt',
        { text: value === data.builtin ? null : value })).text;
    }
  });
}
document.getElementById('cons-prompt-btn').addEventListener('click', openConsolidatePromptWindow);
