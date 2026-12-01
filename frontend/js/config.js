// Shared settings, model list and icons
// Loaded first; every other script uses these.

var canvas = document.getElementById('canvas');
var world = document.getElementById('world');

// View state: screen = world * scale + offset
var view = { x: 0, y: 0, scale: 1 };
var MIN_SCALE = 0.1;
var MAX_SCALE = 5;

// Default node size. 600px wide is about a chat app's message column:
// roughly 75 characters per line, easy to read, and two children side
// by side still fit on a laptop screen when zoomed out a little.
var NODE_W = 600;
var NODE_H = 150;
var MIN_W = 240; // narrowest a node can be resized to

// Placeholder model names until the real local models are wired up
// Models the backend can run (ids must match backend/server.py)
// Replaced by the backend's list as soon as it answers (see updateModelList)
// Text a new tree's "System" box starts with (sent by the backend)
var defaultSystem = null;
function setDefaultSystem(text) {
  if (text == null || defaultSystem !== null) return;
  defaultSystem = text;
  // Fill trees made before the backend answered, if left untouched
  roots.forEach(function (r) { if (r.fillDefaultSystem) r.fillDefaultSystem(); });
}

var MODELS = [
  { id: 'gemma-4-12b', label: 'Gemma 4 12B', thinking: true },
  { id: 'qwen3.5-9b', label: 'Qwen 3.5 9B', thinking: true }
];

// The backend serves this page, so requests go to the same place.
// If the file is opened directly, fall back to the backend's address.
// Bump to throw away saved zoomed-out labels (e.g. after the labelling changes);
// the label queue makes them again
var LABEL_VERSION = 2;

var API_BASE = location.protocol === 'file:' ? 'http://127.0.0.1:8000' : '';

function modelInfo(id) {
  return MODELS.find(function (m) { return m.id === id; }) || { thinking: false };
}
function fillModelOptions(select, value) {
  select.innerHTML = '';
  MODELS.forEach(function (m) {
    var opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    select.appendChild(opt);
  });
  select.value = modelInfo(value).id ? value : MODELS[0].id;
}
// The backend owns the model list; when it reports a different list
// (a model was added or removed), rebuild every dropdown.
function updateModelList(list) {
  if (!list || !list.length || JSON.stringify(list) === JSON.stringify(MODELS)) return;
  MODELS = list;
  roots.forEach(function (r) {
    eachInSubtree(r, function (n) {
      fillModelOptions(n.model, n.model.value);
      n.syncModel();
    });
  });
}

var STOP_ICON =
  '<svg viewBox="0 0 10 10" fill="currentColor"><rect x="2" y="2" width="6" height="6" rx="1"/></svg>';

var X_ICON =
  '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">' +
  '<path d="M2 2l6 6M8 2l-6 6"/></svg>';
var SEND_ICON = // paper airplane
  '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round">' +
  '<path d="M11 1L5.2 6.8"/><path d="M11 1L7.5 11 5.2 6.8 1 4.5z"/></svg>';
var PLUS_ICON =
  '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">' +
  '<path d="M6 1.5v9M1.5 6h9"/></svg>';

// Plant-root icon: a short stem splitting into roots
var ROOT_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">' +
  '<path d="M8 1v6"/><path d="M8 7c0 3-3 3-4 7"/><path d="M8 7c0 3 3 3 4 7"/>' +
  '<path d="M8 7v8"/><path d="M5.5 10.5L3 11"/><path d="M10.5 10.5L13 11"/></svg>';
var CLIP_ICON =
  '<svg class="chip-icon" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round">' +
  '<rect x="2" y="2" width="8" height="9" rx="1.5"/><path d="M4.5 1h3v2h-3z"/><path d="M4 6h4M4 8h3" stroke-linecap="round"/></svg>';

var COPY_ICON =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">' +
  '<rect x="4.5" y="4.5" width="7.5" height="7.5" rx="1.5"/><path d="M9.5 4.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v5.5a1 1 0 0 0 1 1h1.5"/></svg>';

var CHECK_ICON =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M3 7.5l2.5 2.5L11 4.5"/></svg>';

var CHEVRON_ICON =
  '<svg class="chev" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 2l3 3-3 3"/></svg>';

// Consolidate: three lines merging into one
var CONSOLIDATE_ICON =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M2 2.5h3.5L8 7M2 11.5h3.5L8 7M2 7h10M10 5l2 2-2 2"/></svg>';
var UNDO_ICON =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4.5 2.5L2 5l2.5 2.5"/><path d="M2 5h6.5a3.5 3.5 0 0 1 0 7H5"/></svg>';
var PENCIL_ICON =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">' +
  '<path d="M2.5 11.5l.6-3L9.5 2l2.5 2.5-6.4 6.4z"/></svg>';
