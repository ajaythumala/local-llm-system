// Spaces
// Saving whole canvases to disk: snapshot/restore, auto-save, and the top-left menu.

// ---- Snapshot and restore the whole canvas ----
function snapshotCanvas() {
  var nodes = [];
  var ids = new Map();
  roots.forEach(function (r) {
    eachInSubtree(r, function (n) {
      ids.set(n, nodes.length);
      var d = n.getSaveData();
      d.parent = n.parent ? ids.get(n.parent) : null;
      nodes.push(d);
    });
  });
  return {
    version: 1,
    view: { x: Math.round(view.x), y: Math.round(view.y), scale: Math.round(view.scale * 1000) / 1000 },
    nodes: nodes
  };
}

function clearCanvas() {
  roots.slice().forEach(function (r) {
    eachInSubtree(r, function (n) { n.stop(); });
    deleteNode(r);
  });
  roots.length = 0;
  hideGhost();
}

function restoreCanvas(canvasData) {
  clearCanvas();
  if (!canvasData) return;
  var made = [];
  (canvasData.nodes || []).forEach(function (d) {
    var parent = d.parent != null ? made[d.parent] : null;
    var n = createBox(d.x, d.y, d.w || NODE_W, NODE_H, parent || null, true, { note: d.note });
    n.loadSaveData(d);
    if (!parent) roots.push(n);
    made.push(n);
  });
  made.forEach(function (n) { n.refreshStats(); });
  // Notes from before notes could have children: each becomes its own tree
  (canvasData.notes || []).forEach(function (d) {
    var n = createNote(d.x, d.y, d.text, d.w);
    n.refreshStats();
  });
  if (canvasData.view) {
    view.x = canvasData.view.x;
    view.y = canvasData.view.y;
    view.scale = canvasData.view.scale;
    applyView();
  }
}

// ---- Auto-save, the top-left menu, and start-up ----
// Auto-save is gentle on the disk: it checks once a second, writes only
// after the canvas has stopped changing for a moment, never writes when
// nothing changed, and keeps half-finished replies out of the file.
var space = null;         // { id, name } of the open space
var spaceReady = false;   // true once the open space has been loaded
var lastSaved = null;     // JSON of the canvas as last written
var lastSeen = null;      // JSON seen on the previous check
var saving = false;
var spaceBtn = document.getElementById('space-btn');
var spaceName = spaceBtn.querySelector('.name');
var spaceMenu = document.getElementById('space-menu');
var renameInput = document.getElementById('space-rename');
var saveState = document.getElementById('save-state');

function setSaveState(text, isError) {
  saveState.textContent = text;
  saveState.classList.toggle('error', !!isError);
}
function showSpaceName() {
  spaceName.textContent = space ? space.name : '…';
  document.title = space ? space.name + ' · Local LLM System' : 'Local LLM System';
}
function rememberSpace(id) {
  try { localStorage.setItem('lastSpace', id); } catch (e) {}
}
function lastSpaceId() {
  try { return localStorage.getItem('lastSpace'); } catch (e) { return null; }
}

async function api(method, path, body) {
  var res = await fetch(API_BASE + path, {
    method: method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) throw new Error('Backend error ' + res.status);
  return res.json();
}

async function saveNow() {
  if (!spaceReady || !space || saving) return;
  var snap = JSON.stringify(snapshotCanvas());
  if (snap === lastSaved) return;
  saving = true;
  setSaveState('Saving…');
  try {
    await api('PUT', '/api/spaces/' + space.id, { canvas: JSON.parse(snap) });
    lastSaved = snap;
    setSaveState('Saved');
  } catch (e) {
    setSaveState('Not saved: backend offline', true);
  }
  saving = false;
}

setInterval(function () {
  if (!spaceReady || saving) return;
  var snap = JSON.stringify(snapshotCanvas());
  if (snap === lastSaved) { lastSeen = snap; return; }
  if (snap === lastSeen) saveNow();          // unchanged for a second: write it
  else { lastSeen = snap; setSaveState('Edited'); }
}, 1000);

// Closing or reloading the page: send any unsaved changes
window.addEventListener('pagehide', function () {
  if (!spaceReady || !space) return;
  var snap = JSON.stringify(snapshotCanvas());
  if (snap === lastSaved) return;
  var body = JSON.stringify({ canvas: JSON.parse(snap) });
  navigator.sendBeacon(API_BASE + '/api/spaces/' + space.id + '/save',
    new Blob([body], { type: 'application/json' }));
});

async function openSpace(id) {
  var sp = await api('GET', '/api/spaces/' + id);
  spaceReady = false;
  restoreCanvas(sp.canvas);
  if (!sp.canvas) { view.x = 0; view.y = 0; view.scale = 1; applyView(); }
  space = { id: sp.id, name: sp.name };
  rememberSpace(sp.id);
  showSpaceName();
  lastSaved = lastSeen = JSON.stringify(snapshotCanvas());
  spaceReady = true;
  setSaveState('Saved');
}

async function switchSpace(id) {
  if (space && id === space.id) return;
  await saveNow();
  await openSpace(id); // stops any running replies while clearing the canvas
}

async function newSpace() {
  await saveNow();
  var sp = await api('POST', '/api/spaces', { name: 'Untitled space' });
  await openSpace(sp.id);
  startRename();
}

function startRename() {
  if (!space) return;
  closeSpaceMenu();
  renameInput.value = space.name;
  spaceBtn.classList.add('hidden');
  renameInput.classList.remove('hidden');
  renameInput.focus();
  renameInput.select();
}
async function finishRename(keep) {
  if (renameInput.classList.contains('hidden')) return;
  var name = renameInput.value.trim();
  renameInput.classList.add('hidden');
  spaceBtn.classList.remove('hidden');
  if (!keep || !name || name === space.name) return;
  await saveNow();
  spaceReady = false; // no auto-save while the folder is being renamed
  try {
    var res = await api('PUT', '/api/spaces/' + space.id, { name: name });
    space.id = res.id; // the folder name follows the new name
    space.name = res.name;
    rememberSpace(space.id);
    showSpaceName();
  } catch (e) {
    setSaveState('Rename failed: backend offline', true);
  }
  spaceReady = true;
}
renameInput.addEventListener('keydown', function (e) {
  if (e.key === 'Enter') { e.preventDefault(); finishRename(true); }
  if (e.key === 'Escape') { e.preventDefault(); finishRename(false); }
});
renameInput.addEventListener('blur', function () { finishRename(true); });

function closeSpaceMenu() { spaceMenu.classList.add('hidden'); }
async function openSpaceMenu() {
  var list = [];
  try { list = (await api('GET', '/api/spaces')).spaces; } catch (e) {}
  spaceMenu.innerHTML = '';
  var label = document.createElement('div');
  label.className = 'label';
  label.textContent = 'Spaces';
  spaceMenu.appendChild(label);
  list.forEach(function (sp) {
    var b = document.createElement('button');
    b.textContent = sp.name;
    if (space && sp.id === space.id) b.className = 'current';
    b.addEventListener('click', function () { closeSpaceMenu(); switchSpace(sp.id); });
    spaceMenu.appendChild(b);
  });
  var sep = document.createElement('div');
  sep.className = 'sep';
  spaceMenu.appendChild(sep);
  var add = document.createElement('button');
  add.innerHTML = PLUS_ICON + '<span>New space</span>';
  add.addEventListener('click', function () { closeSpaceMenu(); newSpace(); });
  spaceMenu.appendChild(add);
  var ren = document.createElement('button');
  ren.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M2 10l.5-2.5L8 2l2 2-5.5 5.5z"/></svg><span>Rename this space</span>';
  ren.addEventListener('click', startRename);
  spaceMenu.appendChild(ren);
  var del = document.createElement('button');
  del.className = 'danger';
  del.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3.5h8M4.5 3.5V2h3v1.5M3 3.5l.6 6.5h4.8L9 3.5"/></svg><span>Delete this space</span>';
  del.addEventListener('click', function () { closeSpaceMenu(); deleteCurrentSpace(); });
  spaceMenu.appendChild(del);
  spaceMenu.classList.remove('hidden');
}
spaceBtn.addEventListener('click', function () {
  if (spaceMenu.classList.contains('hidden')) openSpaceMenu();
  else closeSpaceMenu();
});
document.addEventListener('pointerdown', function (e) {
  if (!e.target.closest('#spacebar')) closeSpaceMenu();
});
// Keep canvas gestures from starting under the space controls
document.getElementById('spacebar').addEventListener('pointerdown', function (e) {
  e.stopPropagation();
});

// A small yes/no dialog. Resolves true only if the user confirms.
function confirmDialog(html, okLabel) {
  return new Promise(function (resolve) {
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop confirm';
    backdrop.innerHTML =
      '<div class="modal"><div class="confirm-body"></div>' +
      '<div class="confirm-actions"><button class="cancel">Cancel</button>' +
      '<button class="ok"></button></div></div>';
    backdrop.querySelector('.confirm-body').innerHTML = html;
    backdrop.querySelector('.ok').textContent = okLabel;
    document.body.appendChild(backdrop);
    function done(answer) {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(answer);
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
    }
    backdrop.querySelector('.cancel').addEventListener('click', function () { done(false); });
    backdrop.querySelector('.ok').addEventListener('click', function () { done(true); });
    backdrop.addEventListener('pointerdown', function (e) { if (e.target === backdrop) done(false); });
    document.addEventListener('keydown', onKey, true);
    backdrop.querySelector('.cancel').focus();
  });
}

// Delete the open space: its folder goes to the macOS Trash (so it can
// be recovered there), then another space opens. If it was the last
// one, a fresh empty "My space" is created.
async function deleteCurrentSpace() {
  if (!space) return;
  var ok = await confirmDialog(
    'Delete the space <b>' + escapeHtml(space.name) + '</b>?<br><br>' +
    'Its folder will be moved to the macOS Trash, so you can still get it back from there.',
    'Move to Trash');
  if (!ok) return;
  var doomed = space;
  spaceReady = false;  // stop auto-save so it can't recreate the space
  space = null;
  clearCanvas();       // also stops any running replies
  try {
    await api('DELETE', '/api/spaces/' + doomed.id);
    var list = (await api('GET', '/api/spaces')).spaces;
    var next = list[0] || await api('POST', '/api/spaces', { name: 'My space' });
    await openSpace(next.id);
  } catch (e) {
    setSaveState('Delete failed: backend offline', true);
    await bootSpaces();
  }
}

// Start-up: open the last space (or the most recent, or a new one).
// If the backend is down, keep retrying; anything drawn meanwhile is
// put in its own space instead of being replaced.
async function bootSpaces() {
  try {
    var list = (await api('GET', '/api/spaces')).spaces;
    if (roots.length) {
      var rescue = await api('POST', '/api/spaces', { name: 'Recovered canvas' });
      space = { id: rescue.id, name: rescue.name };
      rememberSpace(rescue.id);
      showSpaceName();
      spaceReady = true;
      lastSaved = null;
      await saveNow();
      return;
    }
    var want = lastSpaceId();
    var pick = list.find(function (sp) { return sp.id === want; }) || list[0];
    if (!pick) pick = await api('POST', '/api/spaces', { name: 'My space' });
    await openSpace(pick.id);
  } catch (e) {
    setSaveState('Not saved: backend offline', true);
    spaceName.textContent = 'Offline';
    setTimeout(bootSpaces, 3000);
  }
}
bootSpaces();
