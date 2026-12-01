// Find (Control+F / Command+F)
// A small bar at the top: finds boxes whose question or reply contains the
// typed text (not case sensitive). Every matching box gets a yellow halo and
// the matched text is highlighted yellow; Enter / Shift+Enter (or the arrows)
// step through the boxes, bringing each one into view a little closer up.

var findBar = document.createElement('div');
findBar.id = 'find-bar';
findBar.className = 'hidden';
findBar.innerHTML =
  '<input type="text" placeholder="Find in boxes" spellcheck="false">' +
  '<span class="find-count"></span>' +
  '<button class="find-prev" title="Previous match (Shift+Enter)">' +
    '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5L6 4.5 9 7.5"/></svg></button>' +
  '<button class="find-next" title="Next match (Enter)">' +
    '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5L6 7.5 9 4.5"/></svg></button>' +
  '<button class="find-close" title="Close (Esc)">' + X_ICON + '</button>';
document.body.appendChild(findBar);
var findInput = findBar.querySelector('input');
var findCount = findBar.querySelector('.find-count');
var findHits = [];   // [{ node, ranges }] in tree order
var findIndex = -1;  // which box is current

function clearFindMarks() {
  findHits.forEach(function (h) { h.node.box.classList.remove('find-hit', 'find-current'); });
  if (window.CSS && CSS.highlights) {
    CSS.highlights.delete('find-match');
    CSS.highlights.delete('find-current');
  }
}

// Search again (keeps the current box if it still matches)
function runFind() {
  var keep = findHits[findIndex] ? findHits[findIndex].node : null;
  clearFindMarks();
  findHits = [];
  findIndex = -1;
  var q = findInput.value.replace(/\s+/g, ' ').trim().toLowerCase();
  if (q) {
    roots.forEach(function (r) {
      eachInSubtree(r, function (n) {
        var ranges = [];
        n.box.querySelectorAll('.input, .output').forEach(function (el) {
          var tm = textMap(el);
          var low = tm.text.toLowerCase().replace(/\n/g, ' ');
          for (var p = low.indexOf(q); p >= 0; p = low.indexOf(q, p + q.length)) {
            var rg = mapRange(tm, p, p + q.length);
            if (rg) ranges.push(rg);
          }
        });
        if (ranges.length) findHits.push({ node: n, ranges: ranges });
      });
    });
  }
  findHits.forEach(function (h, i) {
    h.node.box.classList.add('find-hit');
    if (h.node === keep) findIndex = i;
  });
  if (window.CSS && CSS.highlights && window.Highlight) {
    var all = [];
    findHits.forEach(function (h) { all = all.concat(h.ranges); });
    if (all.length) CSS.highlights.set('find-match', new Highlight(...all));
  }
  markCurrent();
}

function markCurrent() {
  findHits.forEach(function (h, i) { h.node.box.classList.toggle('find-current', i === findIndex); });
  var cur = findHits[findIndex];
  if (window.CSS && CSS.highlights && window.Highlight) {
    if (cur) CSS.highlights.set('find-current', new Highlight(...cur.ranges));
    else CSS.highlights.delete('find-current');
  }
  findCount.textContent = !findInput.value.trim() ? ''
    : !findHits.length ? 'No matches'
    : (findIndex >= 0 ? findIndex + 1 : 0) + '/' + findHits.length;
  findBar.classList.toggle('none', !!findInput.value.trim() && !findHits.length);
}

// Go to the next (or previous) matching box: its first match goes to the
// middle of the screen, a little closer up than normal size
function findStep(dir) {
  if (!findHits.length) return;
  findIndex = findIndex < 0 ? (dir > 0 ? 0 : findHits.length - 1)
    : (findIndex + dir + findHits.length) % findHits.length;
  markCurrent();
  var r = findHits[findIndex].ranges[0].getBoundingClientRect();
  var c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
  animateView(c.x, c.y, Math.max(view.scale, 1.1));
}

function openFind() {
  findBar.classList.remove('hidden');
  var sel = window.getSelection();
  var picked = sel && !sel.isCollapsed ? sel.toString().trim() : '';
  if (picked && picked.length < 200 && picked.indexOf('\n') < 0) findInput.value = picked;
  findInput.focus();
  findInput.select();
  runFind();
}
function closeFind() {
  findBar.classList.add('hidden');
  clearFindMarks();
  findHits = [];
  findIndex = -1;
}

var findTimer = null;
findInput.addEventListener('input', function () {
  clearTimeout(findTimer);
  findTimer = setTimeout(function () {
    findIndex = -1;
    runFind();
    if (findHits.length) findStep(1); // jump to the first match as you type
  }, 200);
});
findInput.addEventListener('keydown', function (e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    clearTimeout(findTimer);
    runFind(); // boxes may have changed since the last search
    findStep(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
});
findBar.querySelector('.find-next').addEventListener('click', function () { runFind(); findStep(1); });
findBar.querySelector('.find-prev').addEventListener('click', function () { runFind(); findStep(-1); });
findBar.querySelector('.find-close').addEventListener('click', closeFind);
findBar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });

document.addEventListener('keydown', function (e) {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault(); // instead of the browser's own find
    openFind();
  } else if (e.key === 'Escape' && !findBar.classList.contains('hidden') &&
             !document.querySelector('.modal-backdrop')) {
    closeFind();
  }
});

// While the bar is open, keep the marks in step with edits and new replies
var findWatch = null;
new MutationObserver(function () {
  if (findBar.classList.contains('hidden')) return;
  clearTimeout(findWatch);
  findWatch = setTimeout(runFind, 300);
}).observe(world, { childList: true, subtree: true, characterData: true });
