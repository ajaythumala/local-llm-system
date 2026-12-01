// Zoomed-out labels
// Zoomed out past a set level, each box shows only a 2-4 word label of what
// it's about. Labels are made by short calls to the loaded model, by
// themselves: right after a reply finishes, as many labels are made as fit in
// the idle time you left before your last message (measured with the
// average time one label takes). Sending a message stops labelling at once;
// finished labels are kept. The gear sets the labelling prompt and zoom level.

var labelSettings = { prompt: '', zoom: 0.35, builtin_prompt: '', builtin_zoom: 0.35 };
var labelRun = null;     // { controller } while labelling
var lastReplyAt = 0;     // when the last reply finished
var labelBudget = 0;     // labels to make after the next reply

var GEAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>' +
  '<circle cx="12" cy="12" r="3"/></svg>';

// ---- Bottom-right bar: zoom % and gear ----
var zoomBar = document.createElement('div');
zoomBar.id = 'zoom-bar';
zoomBar.innerHTML =
  '<span class="zoom-pct"></span>' +
  '<button class="gear-btn" title="Label settings">' + GEAR_ICON + '<span>Label Settings</span></button>';
document.body.appendChild(zoomBar);
var zoomPct = zoomBar.querySelector('.zoom-pct');
zoomBar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });

// Called whenever the view changes (from applyView)
function updateLabelView() {
  zoomPct.textContent = Math.round(view.scale * 100) + '%';
  var on = view.scale < labelSettings.zoom;
  if (world.classList.contains('labels') !== on) {
    var editing = document.querySelector('.label-text.editing');
    if (editing) editing.blur(); // zoomed away while editing: keep what was typed
    world.classList.toggle('labels', on);
    if (on) renderAllLabels();
  }
  // Labels keep a readable size on screen however far you zoom out
  world.style.setProperty('--label-size', (15 / view.scale) + 'px');
  // ...then each one shrinks to fit its box, once the zoom settles
  if (on) {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitAllLabels, 150);
  }
}

// Shrink a label's text until it fits inside its box (it wraps first),
// but not below about 7px on screen
var fitTimer = null;
var LABEL_MIN_FIT = 7 / 15;
function fitLabel(n) {
  var el = n.box.querySelector('.node-label');
  if (!el || !world.classList.contains('labels')) return;
  var t = el.firstChild;
  var fit = 1;
  el.style.setProperty('--label-fit', 1);
  function overflows() {
    return el.scrollHeight > el.clientHeight + 1 || t.scrollWidth > t.clientWidth + 1;
  }
  for (var i = 0; i < 10 && fit > LABEL_MIN_FIT && overflows(); i++) {
    fit = Math.max(LABEL_MIN_FIT, fit * 0.85);
    el.style.setProperty('--label-fit', fit);
  }
}
function fitAllLabels() {
  if (!world.classList.contains('labels')) return;
  roots.forEach(function (r) { eachInSubtree(r, fitLabel); });
}

// ---- What a box shows when zoomed out ----
// Queries of up to 3 boxes above, oldest first: context for a sharper label
function labelContext(n) {
  var out = [];
  for (var p = n.parent; p && out.length < 3; p = p.parent) out.unshift(p.prompt().trim());
  return out;
}

function labelSource(n) {
  return n.prompt().trim();
}

// A label is up to date if it was made from this query with this prompt
// (changing the labelling prompt makes every label due again).
// A label you typed yourself always stays.
function labelFresh(n) {
  if (n.labelManual) return true;
  return !!n.label && n.labelFor === labelSource(n) && n.labelPrompt === labelSettings.prompt;
}

function renderLabel(n) {
  var el = n.box.querySelector('.node-label');
  if (!el) {
    el = document.createElement('div');
    el.className = 'node-label';
    el.appendChild(makeLabelText(n));
    n.box.appendChild(el);
  }
  var textEl = el.firstChild;
  if (textEl.classList.contains('editing')) return; // don't touch it while you type
  var fresh = labelFresh(n);
  // Not labelled yet: the first words of the question, faded
  textEl.textContent = fresh ? n.label : (labelSource(n).split(/\s+/).slice(0, 4).join(' ') || '…');
  el.classList.toggle('pending', !fresh);
  fitLabel(n);
}

// The label's text: click it to edit. Enter (or clicking away) saves, Esc
// cancels. Clearing it goes back to the automatic label.
function makeLabelText(n) {
  var t = document.createElement('span');
  t.className = 'label-text';
  t.title = 'Click to edit this label';
  var before = '';
  var cancelled = false;
  // Keep the press from dragging or selecting the box
  t.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  t.addEventListener('click', function () {
    if (t.classList.contains('editing')) return;
    before = t.textContent;
    cancelled = false;
    t.classList.add('editing');
    t.contentEditable = 'plaintext-only'; // no pasted formatting
    t.focus();
    window.getSelection().selectAllChildren(t);
  });
  t.addEventListener('keydown', function (e) {
    e.stopPropagation(); // Enter here must not make a new box
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      cancelled = e.key === 'Escape';
      t.blur();
    }
  });
  t.addEventListener('blur', function () {
    if (!t.classList.contains('editing')) return;
    t.classList.remove('editing');
    t.contentEditable = 'false';
    window.getSelection().removeAllRanges();
    var text = t.textContent.replace(/\s+/g, ' ').trim();
    if (!cancelled && text !== before) {
      n.labelManual = !!text;
      n.label = text || null;
    }
    renderLabel(n);
  });
  return t;
}

// Pressing anywhere else saves the label being edited
document.addEventListener('pointerdown', function (e) {
  var editing = document.querySelector('.label-text.editing');
  if (editing && !editing.contains(e.target)) editing.blur();
}, true);

function renderAllLabels() {
  roots.forEach(function (r) { eachInSubtree(r, renderLabel); });
}

// ---- The labelling queue ----
// Average time one label takes, remembered in this browser
function avgLabelMs() {
  try { return parseFloat(localStorage.getItem('avgLabelMs')) || 0; } catch (e) { return 0; }
}
function recordLabelMs(ms) {
  var avg = avgLabelMs();
  try { localStorage.setItem('avgLabelMs', String(avg ? avg * 0.7 + ms * 0.3 : ms)); } catch (e) {}
}

// Boxes that need a label: the one that just answered first, then the rest
function labelQueue(first) {
  var todo = [];
  function want(n) {
    var src = labelSource(n);
    // Only boxes with a reply get a label (made from the query alone)
    return n.answer && src && !labelFresh(n) && todo.indexOf(n) < 0;
  }
  if (first && want(first)) todo.push(first);
  roots.forEach(function (r) { eachInSubtree(r, function (n) { if (want(n)) todo.push(n); }); });
  return todo;
}

function cancelLabeling() {
  if (labelRun) labelRun.controller.abort();
  labelRun = null;
}

// You sent a message: stop labelling, and work out how many labels fit in
// the idle time since the last reply
function labelsOnSend() {
  cancelLabeling();
  if (!lastReplyAt) { labelBudget = 0; return; }
  var idle = Date.now() - lastReplyAt;
  var avg = avgLabelMs();
  labelBudget = avg ? Math.floor(idle / avg) : 1; // no average yet: make one to measure
}

// A reply finished: make that many labels now, one at a time
async function labelsOnReply(node) {
  lastReplyAt = Date.now();
  var todo = labelQueue(node).slice(0, labelBudget);
  labelBudget = 0;
  if (!todo.length) return;
  var run = labelRun = { controller: new AbortController() };
  for (var i = 0; i < todo.length && labelRun === run; i++) {
    var n = todo[i];
    var src = labelSource(n);
    var started = performance.now();
    try {
      var res = await fetch(API_BASE + '/api/label', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: labelSettings.prompt, question: src, context: labelContext(n) }),
        signal: run.controller.signal
      });
      var data = await res.json();
      if (!res.ok) break; // no model loaded, or the backend is down
      recordLabelMs(performance.now() - started);
      if (data.label && n.box.isConnected && !n.labelManual) {
        n.label = data.label;   // kept even if labelling is stopped later
        n.labelFor = src;
        n.labelPrompt = labelSettings.prompt;
        renderLabel(n);
      }
    } catch (e) {
      break; // stopped because you sent a message
    }
  }
  if (labelRun === run) labelRun = null;
}

// ---- Gear: the labelling prompt and the zoom level ----
zoomBar.querySelector('.gear-btn').addEventListener('click', function () {
  var backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop prompt-editor';
  backdrop.innerHTML =
    '<div class="modal">' +
      '<div class="modal-head"><span class="modal-title">Label settings</span>' +
      '<span class="modal-size">For the zoomed-out view</span>' +
      '<span class="close" title="Close">' + X_ICON + '</span></div>' +
      '<label class="setting-label">Labelling prompt</label>' +
      '<textarea spellcheck="false"></textarea>' +
      '<label class="setting-label">Show labels when zoomed out below ' +
      '<input class="zoom-input" type="number" min="5" max="100" step="5"> %</label>' +
      '<div class="confirm-actions">' +
        '<button class="reset">Reset to original</button>' +
        '<button class="cancel">Cancel</button><button class="ok">Save</button>' +
      '</div>' +
    '</div>';
  var text = backdrop.querySelector('textarea');
  var zoomIn = backdrop.querySelector('.zoom-input');
  text.value = labelSettings.prompt;
  text.style.minHeight = '90px';
  zoomIn.value = Math.round(labelSettings.zoom * 100);
  document.body.appendChild(backdrop);

  function close() {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
  backdrop.querySelector('.close').addEventListener('click', close);
  backdrop.querySelector('.cancel').addEventListener('click', close);
  backdrop.addEventListener('pointerdown', function (e) { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey, true);
  backdrop.querySelector('.reset').addEventListener('click', function () {
    text.value = labelSettings.builtin_prompt;
    zoomIn.value = Math.round(labelSettings.builtin_zoom * 100);
  });
  backdrop.querySelector('.ok').addEventListener('click', async function () {
    try {
      var res = await fetch(API_BASE + '/api/label-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: text.value, zoom: (parseFloat(zoomIn.value) || 35) / 100 })
      });
      labelSettings = await res.json();
      updateLabelView();
      if (world.classList.contains('labels')) renderAllLabels(); // old labels show as due
      close();
    } catch (e) {
      alert("Couldn't save: the backend is offline.");
    }
  });
});

// ---- Start-up ----
(async function loadLabelSettings() {
  try {
    labelSettings = await (await fetch(API_BASE + '/api/label-settings')).json();
  } catch (e) {
    setTimeout(loadLabelSettings, 3000);
  }
  updateLabelView();
})();
updateLabelView();
