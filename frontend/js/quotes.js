// Quotes
// Type " in a box to quote an earlier reply on the same branch. While the
// quote is open, the rest of a matching sentence is suggested in faint text:
//   Tab accepts it all, → accepts the next word, ← takes back the last
//   accepted word, Backspace works too, ↓/↑ switch between matches,
//   Esc hides the suggestion. Typing the closing " ends the quote.
// Or, with a quote open, select text in an earlier reply: it's previewed in
// the quote; Tab keeps it, clearing the selection takes it back out.
// After sending, the quote and the text it came from get a soft highlight
// and a line between them.

var QUOTE_CHARS = /["“”]/;

// ---- Reading the text of a box (reply or input) with a map back to the page ----
// Returns { text, map } where text has whitespace collapsed, a "\n" between
// blocks, and math written as $tex$. map[i] tells where character i lives:
// { node, offset } for plain text, { el } for a formula, null for a break.
function textMap(root) {
  var text = '';
  var map = [];
  function add(ch, where) {
    if (/\s/.test(ch)) {
      var last = text[text.length - 1];
      if (!text || last === ' ' || last === '\n') return;
      ch = ' ';
    }
    text += ch;
    map.push(where);
  }
  function brk() {
    if (!text) return;
    if (text[text.length - 1] === ' ') { text = text.slice(0, -1); map.pop(); }
    if (text[text.length - 1] !== '\n') { text += '\n'; map.push(null); }
  }
  function walk(el) {
    el.childNodes.forEach(function (n) {
      if (n.nodeType === 3) {
        for (var i = 0; i < n.data.length; i++) {
          if (n.data[i] !== '​') add(n.data[i], { node: n, offset: i });
        }
      } else if (n.nodeType === 1) {
        if (n.classList.contains('quote-ghost') || n.classList.contains('chip')) return;
        if (n.dataset.tex != null) { // a formula: use its source
          var s = '$' + n.dataset.tex + '$';
          for (var j = 0; j < s.length; j++) add(s[j], { el: n });
          return;
        }
        var block = /^(P|DIV|LI|UL|OL|H[1-6]|PRE|BLOCKQUOTE|TABLE|TR|BR|HR)$/.test(n.nodeName);
        if (block) brk();
        walk(n);
        if (block) brk();
      }
    });
  }
  walk(root);
  return { text: text, map: map };
}

// A page Range covering characters [start, end) of a textMap
function mapRange(tm, start, end) {
  var a = tm.map[start], b = tm.map[end - 1];
  for (var i = start; !a && i < end; i++) a = tm.map[i];
  for (var k = end - 1; !b && k >= start; k--) b = tm.map[k];
  if (!a || !b) return null;
  var r = document.createRange();
  if (a.el) r.setStartBefore(a.el); else r.setStart(a.node, a.offset);
  if (b.el) r.setEndAfter(b.el); else r.setEnd(b.node, b.offset + 1);
  return r;
}

function isWordChar(ch) { return !!ch && /[\p{L}\p{N}]/u.test(ch); }

// Where a box's quotable text is: a chat box's reply, or a note's own text
function quoteTextEl(n) {
  return n.box.querySelector(n.isNote ? '.input' : '.output');
}
function hasQuoteText(n) {
  return n.isNote ? !!n.prompt().trim() : !!n.answer;
}

// Replies of the ancestors on this branch, nearest first (for a note: the
// notes above it)
function ancestorOutputs(node) {
  var out = [];
  for (var n = node.parent; n; n = n.parent) {
    if (hasQuoteText(n)) out.push({ node: n, el: quoteTextEl(n) });
  }
  return out;
}

// Every place where the typed words start a word in an ancestor's reply;
// each gives the rest of that sentence as the suggestion. Order: the most
// recent exchange first, and inside a reply the last occurrence first.
// Each match is { rest, src (the ancestor), at (where the quote starts) }.
function findSuggestions(node, query) {
  var q = query.replace(/\s+/g, ' ').toLowerCase();
  if (!q.trim()) return [];
  var found = [];
  var seen = {};
  ancestorOutputs(node).forEach(function (src) {
    var tm = textMap(src.el);
    var low = tm.text.toLowerCase();
    for (var p = low.lastIndexOf(q); p !== -1; p = p > 0 ? low.lastIndexOf(q, p - 1) : -1) {
      if (isWordChar(low[p - 1])) continue; // must start at the start of a word
      var from = p + q.length;
      var end = from;
      while (end < tm.text.length) {
        var ch = tm.text[end];
        if (ch === '\n') break;
        if (/[.!?]/.test(ch) && (end + 1 === tm.text.length || /\s/.test(tm.text[end + 1]))) { end++; break; }
        end++;
      }
      var rest = tm.text.slice(from, end);
      if (!rest || seen[rest]) continue;
      seen[rest] = true;
      found.push({ rest: rest, src: src.node, at: p });
    }
  });
  return found;
}

// ---- The suggestion while typing ----
function attachQuotes(node, input) {
  var ghost = null;    // the faint suggestion text after the caret
  var busy = false;    // true while we edit the text ourselves
  var session = null;  // { start, typedLen, matches, index } while a quote is open

  function removeGhost() {
    if (ghost && ghost.parentNode) ghost.remove();
    ghost = null;
  }

  // Text before the caret, and the open quote's text if the caret is in one
  function openQuote() {
    var sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed || !input.contains(sel.anchorNode)) return null;
    var r = document.createRange();
    r.selectNodeContents(input);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    var before = r.toString().replace(/​/g, '');
    var count = 0, last = -1;
    for (var i = 0; i < before.length; i++) {
      if (QUOTE_CHARS.test(before[i])) { count++; last = i; }
    }
    if (count % 2 === 0) return null;
    return { start: last, query: before.slice(last + 1) };
  }

  // deleting: true when this refresh follows a Backspace/Delete
  function refresh(deleting) {
    removeGhost();
    var q = openQuote();
    if (!q) { session = null; rememberCaret(); return; }
    if (!session || session.start !== q.start) {
      session = { start: q.start, typedLen: null, matches: [], index: 0, key: null, hidden: false };
    }
    // Deleting your own typing really deletes it: don't bring it back as a
    // suggestion until you type again. Deleting accepted words un-commits them.
    if (deleting === true) {
      session.hidden = session.typedLen === null || q.query.length < session.typedLen;
    } else if (deleting === false) {
      session.hidden = false;
    }
    // Text you took back with ← or Backspace counts as not accepted anymore
    if (session.typedLen !== null) session.typedLen = Math.min(session.typedLen, q.query.length);
    var matches = findSuggestions(node, q.query);
    var keep = matches.findIndex(function (m) { return m.rest === session.key; });
    session.matches = matches;
    session.index = keep >= 0 ? keep : 0;
    show();
    rememberCaret();
  }

  function show() {
    removeGhost();
    var match = session && !session.hidden && session.matches[session.index];
    var rest = match && match.rest;
    if (!rest) return;
    var sel = window.getSelection();
    var r = sel.getRangeAt(0);
    // Editing in the middle of the text: no suggestion there
    var after = document.createRange();
    after.selectNodeContents(input);
    after.setStart(r.endContainer, r.endOffset);
    var next = after.toString().replace(/\u200B/g, '');
    if (next && !/^\s*($|["“”\n])/.test(next)) return;
    ghost = document.createElement('span');
    ghost.className = 'quote-ghost';
    ghost.contentEditable = 'false';
    ghost.textContent = rest;
    r.insertNode(ghost);
    r.setStartBefore(ghost);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    session.key = rest;
  }

  // Remember the caret of the open quote, so text selected in an earlier
  // reply can be dropped in there (see "Quoting by selecting" below)
  function rememberCaret() {
    var sel = window.getSelection();
    if (session && sel.rangeCount && input.contains(sel.anchorNode)) {
      quotePick.target = { node: node, input: input, caret: sel.getRangeAt(0).cloneRange(), refresh: refresh };
    } else if (quotePick.target && quotePick.target.input === input && !quotePick.span) {
      quotePick.target = null;
    }
  }

  function accept(text) {
    var q = openQuote();
    if (session.typedLen === null) session.typedLen = q ? q.query.length : 0;
    // Remember the exact place you picked, for the highlight after sending
    var m = session.matches[session.index];
    if (m) node.quoteChoices.push({ src: m.src, at: m.at });
    removeGhost();
    busy = true;
    document.execCommand('insertText', false, text);
    busy = false;
    session.hidden = false;
    refresh();
  }

  input.addEventListener('input', function (e) {
    if (node.isNote) relinkNote(node); // notes are never sent: link as you type
    if (busy) return;
    refresh((e.inputType || '').indexOf('delete') === 0);
  });
  input.addEventListener('blur', function () { removeGhost(); session = null; });
  input.addEventListener('click', function () { refresh(); });

  input.addEventListener('keydown', function (e) {
    if (e.key === 'Backspace' || e.key === 'Delete') { removeGhost(); return; }
    if (!session || e.metaKey || e.ctrlKey || e.altKey) return;
    var match = !session.hidden && session.matches[session.index];
    var rest = match && match.rest;
    if (e.key === 'Tab' && rest) {
      e.preventDefault();
      accept(rest);
    } else if (e.key === 'ArrowRight' && rest) {
      e.preventDefault();
      accept(rest.match(/^\s*\S+/)[0]);
    } else if (e.key === 'ArrowLeft' && session.typedLen !== null) {
      var q = openQuote();
      if (!q || q.query.length <= session.typedLen) return;
      e.preventDefault();
      // Take back the last accepted word (never text you typed yourself)
      var cut = q.query.replace(/\s*\S+\s*$/, '').length;
      cut = Math.max(cut, session.typedLen);
      removeGhost();
      var sel = window.getSelection();
      for (var i = q.query.length; i > cut; i--) sel.modify('extend', 'backward', 'character');
      busy = true;
      document.execCommand('delete');
      busy = false;
      session.hidden = false;
      refresh();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rest && session.matches.length > 1) {
      e.preventDefault();
      var n = session.matches.length;
      session.index = (session.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      show();
    } else if (e.key === 'Escape' && ghost) {
      e.preventDefault();
      session.matches = [];
      removeGhost();
    }
  });
}

// ---- Quoting by selecting text in an earlier reply ----
// target: the box whose quote is open (and where its caret was)
// span:   the previewed text in that box, until Tab keeps it
var quotePick = { target: null, span: null, src: null, at: 0, text: '' };

// The characters of a reply's text (see textMap) that the selection covers
function selectedInMap(tm, range) {
  var start = -1, end = -1;
  for (var i = 0; i < tm.map.length; i++) {
    var m = tm.map[i];
    if (!m) continue;
    var inside = m.el ? range.intersectsNode(m.el)
      : range.comparePoint(m.node, m.offset) === 0 && range.comparePoint(m.node, m.offset + 1) === 0;
    if (inside) { if (start < 0) start = i; end = i + 1; }
  }
  return start < 0 ? null : { start: start, end: end };
}

function dropPick() {
  if (quotePick.span) {
    var parent = quotePick.span.parentNode;
    quotePick.span.remove();
    if (parent) parent.dispatchEvent(new Event('input', { bubbles: true }));
  }
  quotePick.span = null;
}

var pickFrame = false;
document.addEventListener('selectionchange', function () {
  if (!quotePick.target || pickFrame) return;
  pickFrame = true;
  requestAnimationFrame(function () {
    pickFrame = false;
    var t = quotePick.target;
    if (!t) return;
    var sel = window.getSelection();
    var range = sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
    // Only replies of boxes above this one on the same branch (for a note:
    // any chat box's reply)
    var src = null;
    if (range) {
      quoteSources(t.node).forEach(function (n) {
        var out = n.box.querySelector('.output');
        if (!src && out.contains(range.commonAncestorContainer)) src = { node: n, el: out };
      });
    }
    if (!src) {
      // Selection cleared or somewhere else: take the preview back out
      dropPick();
      return;
    }
    var tm = textMap(src.el);
    var hit = selectedInMap(tm, range);
    if (!hit) return;
    var text = tm.text.slice(hit.start, hit.end).replace(/\s+/g, ' ');
    var lead = text.length - text.replace(/^\s+/, '').length;
    text = text.trim();
    if (!text) return;
    if (!quotePick.span) {
      quotePick.span = document.createElement('span');
      quotePick.span.className = 'quote-pick';
      t.caret.insertNode(quotePick.span);
    }
    quotePick.span.textContent = text;
    quotePick.src = src.node;
    quotePick.at = hit.start + lead;
    quotePick.text = text;
    t.input.dispatchEvent(new Event('input', { bubbles: true })); // box grows, autosave
  });
});

// Boxes whose replies a box can quote by selecting: the ones above it on its
// branch; for a note, every chat box with a reply
function quoteSources(node) {
  var out = [];
  if (node.isNote) {
    roots.forEach(function (r) {
      eachInSubtree(r, function (n) { if (n.answer && !n.isNote) out.push(n); });
    });
  } else {
    for (var n = node.parent; n; n = n.parent) if (n.answer) out.push(n);
  }
  return out;
}
function nodeByUid(uid) {
  var found = null;
  roots.forEach(function (r) {
    eachInSubtree(r, function (n) { if (n.uid === uid) found = n; });
  });
  return found;
}

// Tab keeps the previewed text as real text in the quote
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Tab' || !quotePick.span || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  var t = quotePick.target;
  var span = quotePick.span;
  var textNode = document.createTextNode(span.textContent);
  span.replaceWith(textNode);
  quotePick.span = null;
  if (t.node.isNote) {
    // Notes are never sent, so the link is made right away. It points at the
    // exact box and place picked (no matching by text).
    t.node.quoteLinks.push({ text: quotePick.text, srcId: quotePick.src.uid, at: quotePick.at, srcText: quotePick.text });
    scheduleQuoteLinks();
  } else {
    t.node.quoteChoices.push({ src: quotePick.src, at: quotePick.at, text: quotePick.text });
  }
  t.input.focus();
  var r = document.createRange();
  r.setStartAfter(textNode);
  r.collapse(true);
  var sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  t.refresh(false); // suggestions continue from here
}, true);

// Clicking away from the quote and the replies above it ends picking
document.addEventListener('pointerdown', function (e) {
  var t = quotePick.target;
  if (!t || t.input.contains(e.target)) return;
  var srcs = quoteSources(t.node);
  for (var i = 0; i < srcs.length; i++) {
    if (srcs[i].box.querySelector('.output').contains(e.target)) return;
  }
  dropPick();
  quotePick.target = null;
}, true);

// ---- After sending: which quotes came from an earlier reply ----
function quotesIn(node) {
  var text = textMap(node.box.querySelector('.input')).text;
  var out = [];
  var re = /["“”]([^"“”]+)["“”]/g, m;
  while ((m = re.exec(text))) {
    var q = m[1].trim();
    if (q.length >= 2 && out.indexOf(q) < 0) out.push(q);
  }
  return out;
}

function ancestorUp(node, up) {
  var n = node;
  for (var i = 0; i < up && n; i++) n = n.parent;
  return n;
}

// Is quote q found at position at in this ancestor's reply?
function sourceAt(src, q, at) {
  if (!src || !hasQuoteText(src)) return null;
  var tm = textMap(quoteTextEl(src));
  var low = tm.text.toLowerCase().replace(/\n/g, ' ');
  return low.substr(at, q.length) === q ? mapRange(tm, at, at + q.length) : null;
}

// Last place q occurs in text where it starts at the start of a word (it may
// end mid-word), so "it" matches "it is" but not the "it" in "within". -1 if none.
function lastWordStart(text, q) {
  for (var p = text.lastIndexOf(q); p !== -1; p = p > 0 ? text.lastIndexOf(q, p - 1) : -1) {
    if (!isWordChar(q[0]) || !isWordChar(text[p - 1])) return p;
  }
  return -1;
}

// Where a quote comes from: the place you picked from the suggestions if it
// still matches; otherwise the most recent exchange and its last occurrence.
// Returns { range, up, at } or null.
function findQuoteSource(node, quote, link) {
  var q = quote.replace(/\s+/g, ' ').toLowerCase();
  if (link && link.srcId) { // a note's quote: only the exact place picked
    var at = sourceAt(nodeByUid(link.srcId), (link.srcText || quote).replace(/\s+/g, ' ').toLowerCase(), link.at);
    return at ? { range: at, at: link.at } : null;
  }
  if (link && link.up != null) {
    var part = link.srcText ? link.srcText.replace(/\s+/g, ' ').toLowerCase() : q;
    var picked = sourceAt(ancestorUp(node, link.up), part, link.at);
    if (picked) return { range: picked, up: link.up, at: link.at };
  }
  var up = 0;
  for (var n = node.parent; n; n = n.parent) {
    up++;
    if (!hasQuoteText(n)) continue;
    var tm = textMap(quoteTextEl(n));
    var p = lastWordStart(tm.text.toLowerCase().replace(/\n/g, ' '), q);
    if (p >= 0) return { range: mapRange(tm, p, p + q.length), up: up, at: p };
  }
  return null;
}

// Called when a box is sent: remember the quotes that match an earlier reply
function linkQuotes(node) {
  var choices = node.quoteChoices || [];
  node.quoteLinks = [];
  quotesIn(node).forEach(function (text) {
    var found = quoteLinkFor(node, text, choices);
    if (found) node.quoteLinks.push(found);
  });
  node.quoteChoices = [];
  scheduleQuoteLinks();
}

// A note, on every edit: keep the links picked from chat replies, and link
// each quote that matches a note above it
function relinkNote(node) {
  var keep = node.quoteLinks.filter(function (l) { return l.srcId; });
  quotesIn(node).forEach(function (text) {
    var low = text.toLowerCase();
    if (keep.some(function (l) { return low.indexOf(l.text.toLowerCase()) >= 0; })) return;
    var found = quoteLinkFor(node, text, node.quoteChoices || []);
    if (found) keep.push(found);
  });
  node.quoteLinks = keep;
  scheduleQuoteLinks();
}

// The link for one quote: a suggestion you picked, if it fits; otherwise the
// most recent match above
function quoteLinkFor(node, text, choices) {
  var q = text.replace(/\s+/g, ' ').toLowerCase();
  var found = null;
  for (var i = choices.length - 1; i >= 0 && !found; i--) { // newest pick first
    var c = choices[i];
    // A selected piece (c.text) only needs to be inside the quote
    var part = c.text ? c.text.replace(/\s+/g, ' ').toLowerCase() : q;
    if (q.indexOf(part) >= 0 && sourceAt(c.src, part, c.at)) {
      var up = 0;
      for (var n = node; n && n !== c.src; n = n.parent) up++;
      if (n) found = { up: up, at: c.at, srcText: c.text };
    }
  }
  found = found || findQuoteSource(node, text);
  return found ? { text: text, up: found.up, at: found.at, srcText: found.srcText } : null;
}

// ---- Drawing the highlights and lines ----
var quoteLayer = document.createElementNS(SVG_NS, 'svg');
quoteLayer.setAttribute('class', 'quote-links');
world.appendChild(quoteLayer);
var quoteFrame = false;

function scheduleQuoteLinks() {
  if (quoteFrame) return;
  quoteFrame = true;
  requestAnimationFrame(drawQuoteLinks);
}

var quotePairs = [];   // { here, there, path } for each drawn quote and its source
var activePair = null; // the pair under the mouse, shown brighter

function drawQuoteLinks() {
  quoteFrame = false;
  quoteLayer.innerHTML = '';
  quotePairs = [];
  activePair = null;
  var ranges = [];
  roots.forEach(function (r) {
    eachInSubtree(r, function (n) {
      if (!n.quoteLinks || !n.quoteLinks.length) return;
      var tm = textMap(n.box.querySelector('.input'));
      var low = tm.text.toLowerCase().replace(/\n/g, ' ');
      n.quoteLinks = n.quoteLinks.filter(function (link) {
        if (typeof link === 'string') link = { text: link }; // older saves
        var q = link.text;
        var p = low.indexOf(q.replace(/\s+/g, ' ').toLowerCase());
        if (p < 0) return false; // the quote was deleted: forget the link
        var here = mapRange(tm, p, p + q.length);
        var there = findQuoteSource(n, q, link);
        if (here) ranges.push(here);
        if (here && there && there.range) {
          ranges.push(there.range);
          var line = drawQuoteLine(here, there.range) || {};
          var key = n.uid + '|' + q;
          if (keptLine && keptLine.key === key && line.path) {
            line.path.classList.add('kept');
            line.hit.classList.add('kept');
          }
          quotePairs.push({ here: here, there: there.range, path: line.path, hit: line.hit, key: key });
        }
        return true;
      });
    });
  });
  if (window.CSS && CSS.highlights && window.Highlight) {
    CSS.highlights.set('quote-ref', new Highlight(...ranges));
    CSS.highlights.delete('quote-ref-active');
  }
}

// Hovering a quote, its source, or the line between them brightens that pair
function setActivePair(pair) {
  if (pair === activePair) return;
  if (activePair && activePair.path) activePair.path.classList.remove('active');
  activePair = pair;
  if (pair && pair.path) pair.path.classList.add('active');
  if (window.CSS && CSS.highlights && window.Highlight) {
    if (pair) CSS.highlights.set('quote-ref-active', new Highlight(pair.here, pair.there));
    else CSS.highlights.delete('quote-ref-active');
  }
}

function overRange(range, x, y) {
  var rects = range.getClientRects();
  for (var i = 0; i < rects.length; i++) {
    var r = rects[i];
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
  }
  return false;
}

var pairFrame = false;
document.addEventListener('pointermove', function (e) {
  if (!quotePairs.length || pairFrame) return;
  pairFrame = true;
  var x = e.clientX, y = e.clientY, target = e.target;
  requestAnimationFrame(function () {
    pairFrame = false;
    var hit = null;
    for (var i = 0; i < quotePairs.length && !hit; i++) {
      var p = quotePairs[i];
      if (target === p.path || target === p.hit || overRange(p.here, x, y) || overRange(p.there, x, y)) hit = p;
    }
    setActivePair(hit);
  });
});

// ---- Double-clicking a highlight jumps to the other one of its pair;
// clicking the line between them fits both boxes on screen ----
var viewAnim = null;
// Smoothly move the view so world point (cx, cy) ends up at the middle of
// the screen, at the given zoom
function animateView(cx, cy, scale, onDone) {
  var W = window.innerWidth, H = window.innerHeight;
  var s0 = view.scale;
  var c0 = toWorld(W / 2, H / 2);
  var t0 = performance.now(), dur = 420;
  cancelAnimationFrame(viewAnim);
  zoomGoal = null; // stop any zoom that's still easing
  function step(now) {
    var t = Math.min(1, (now - t0) / dur);
    var e = 1 - Math.pow(1 - t, 3);
    var s = s0 * Math.pow(scale / s0, e);
    var x = c0.x + (cx - c0.x) * e, y = c0.y + (cy - c0.y) * e;
    view.scale = s;
    view.x = W / 2 - x * s;
    view.y = H / 2 - y * s;
    requestView();
    if (t < 1) viewAnim = requestAnimationFrame(step);
    else if (onDone) onDone();
  }
  viewAnim = requestAnimationFrame(step);
}
function rectCenterWorld(r) {
  return toWorld(r.left + r.width / 2, r.top + r.height / 2);
}
// Center a highlight on screen (zoom unchanged)
function panTo(range) {
  var r = range.getBoundingClientRect();
  if (!r.width && !r.height) return;
  var c = rectCenterWorld(r);
  animateView(c.x, c.y, view.scale);
}
// Fit both boxes of a pair on screen with room around them. It only zooms
// out (never in), and not past the furthest zoom allowed.
var keptLine = null; // { key, scale }: the clicked line, shown at any zoom until you zoom
function checkKeptLine() { // called on every view change
  if (!keptLine || keptLine.scale == null || Math.abs(view.scale - keptLine.scale) < 1e-6) return;
  keptLine = null;
  quoteLayer.classList.remove('keep-one');
  scheduleQuoteLinks();
}
function fitPair(pair) {
  var boxes = [pair.here, pair.there].map(function (rg) {
    var el = rg.startContainer.nodeType === 1 ? rg.startContainer : rg.startContainer.parentElement;
    return el && el.closest('.box');
  });
  if (!boxes[0] || !boxes[1]) return;
  var a = boxes[0].getBoundingClientRect(), b = boxes[1].getBoundingClientRect();
  var left = Math.min(a.left, b.left), right = Math.max(a.right, b.right);
  var top = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
  var pad = 60, topBar = 50; // leave room for the bars at the top
  var availW = window.innerWidth - pad * 2, availH = window.innerHeight - pad * 2 - topBar;
  var fit = view.scale * Math.min(availW / (right - left), availH / (bottom - top));
  var scale = Math.max(MIN_SCALE, Math.min(view.scale, fit));
  var c = toWorld((left + right) / 2, (top + bottom) / 2);
  // shift down a little so the top bars don't cover the boxes
  // The clicked line stays visible even if this zooms out past where lines
  // are hidden; the next zoom in or out ends that
  keptLine = { key: pair.key, scale: null };
  quoteLayer.classList.add('keep-one');
  scheduleQuoteLinks();
  animateView(c.x, c.y - topBar / 2 / scale, scale, function () {
    if (keptLine && keptLine.key === pair.key) keptLine.scale = view.scale;
  });
}

document.addEventListener('click', function (e) {
  if (!quotePairs.length) return;
  for (var i = 0; i < quotePairs.length; i++) {
    var p = quotePairs[i];
    if (e.target === p.path || e.target === p.hit) {
      fitPair(p);
      setActivePair(p);
      return;
    }
  }
});
document.addEventListener('dblclick', function (e) {
  if (!quotePairs.length) return;
  if (e.target.closest && e.target.closest('button, .chip, #quote-bar')) return;
  for (var i = 0; i < quotePairs.length; i++) {
    var p = quotePairs[i];
    var to = overRange(p.here, e.clientX, e.clientY) ? p.there
      : overRange(p.there, e.clientX, e.clientY) ? p.here : null;
    if (!to) continue;
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) sel.collapseToEnd(); // drop the word a double-click selects
    panTo(to);
    setActivePair(p);
    return;
  }
});

// A curve from the top of the quote up to the bottom of its source
function drawQuoteLine(from, to) {
  var a = from.getClientRects()[0], b = to.getClientRects()[to.getClientRects().length - 1];
  if (!a || !b) return;
  var p1 = toWorld(a.left + Math.min(a.width, 40) / 2, a.top);
  var p2 = toWorld(b.left + Math.min(b.width, 40) / 2, b.bottom);
  var mid = (p1.y + p2.y) / 2;
  var d = 'M' + p1.x + ',' + p1.y + ' C' + p1.x + ',' + mid + ' ' + p2.x + ',' + mid + ' ' + p2.x + ',' + p2.y;
  var path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  quoteLayer.appendChild(path);
  // A wider invisible copy, so the line is easy to hover
  var hit = document.createElementNS(SVG_NS, 'path');
  hit.setAttribute('d', d);
  hit.setAttribute('class', 'hit');
  quoteLayer.appendChild(hit);
  return { path: path, hit: hit };
}

// ---- "Quote" / "Quote in new branch" bar over text selected in a reply ----
// Quote: put it in the empty box waiting below that reply (made if needed).
// Quote in new branch: a new box under that reply, with the quote in it.
var quoteBar = document.createElement('div');
quoteBar.id = 'quote-bar';
quoteBar.className = 'hidden';
quoteBar.innerHTML = '<button data-act="here">Quote</button><button data-act="branch">Quote in new branch</button>';
document.body.appendChild(quoteBar);
var barPick = null; // { node, at, text } of the current selection

function hideQuoteBar() {
  quoteBar.classList.add('hidden');
  barPick = null;
}

// The node whose reply holds this page position, if any
function nodeOfOutput(el) {
  var found = null;
  roots.forEach(function (r) {
    eachInSubtree(r, function (n) {
      if (!found && n.answer && n.box.querySelector('.output').contains(el)) found = n;
    });
  });
  return found;
}

var barFrame = false;
var mouseHeld = false; // while dragging out a selection, wait before showing the bar

function updateQuoteBar() {
  if (barFrame) return;
  barFrame = true;
  requestAnimationFrame(function () {
    barFrame = false;
    if (mouseHeld) { hideQuoteBar(); return; }
    var sel = window.getSelection();
    var range = sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
    var node = range && !quotePick.target ? nodeOfOutput(range.commonAncestorContainer) : null;
    if (!node) { hideQuoteBar(); return; }
    var tm = textMap(node.box.querySelector('.output'));
    var hit = selectedInMap(tm, range);
    if (!hit) { hideQuoteBar(); return; }
    var raw = tm.text.slice(hit.start, hit.end).replace(/\s+/g, ' ');
    var lead = raw.length - raw.replace(/^\s+/, '').length;
    var text = raw.trim();
    if (!text) { hideQuoteBar(); return; }
    barPick = { node: node, at: hit.start + lead, text: text };
    // Just above the selection; below it if that would hit the top bars
    quoteBar.classList.remove('hidden');
    var r = range.getBoundingClientRect();
    var w = quoteBar.offsetWidth, h = quoteBar.offsetHeight;
    var top = r.top - h - 8;
    if (top < 56) top = r.bottom + 8;
    var left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    quoteBar.style.top = top + 'px';
    quoteBar.style.left = left + 'px';
  });
}
document.addEventListener('selectionchange', updateQuoteBar);
document.addEventListener('pointerdown', function (e) {
  if (!quoteBar.contains(e.target)) mouseHeld = true;
}, true);
document.addEventListener('pointerup', function () {
  if (!mouseHeld) return;
  mouseHeld = false;
  updateQuoteBar(); // selection finished: now show the bar
}, true);

// Keep the selection when pressing the buttons
quoteBar.addEventListener('mousedown', function (e) { e.preventDefault(); });
quoteBar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
quoteBar.addEventListener('click', function (e) {
  var btn = e.target.closest('button');
  if (!btn || !barPick) return;
  var pick = barPick;
  var target = null;
  if (btn.dataset.act === 'here') {
    // The empty box waiting below: a direct child without an answer, or the
    // only unanswered box further down; otherwise a new one
    target = pick.node.children.find(function (c) { return !c.answer; }) || null;
    if (!target) {
      var empty = [];
      pick.node.children.forEach(function (c) {
        eachInSubtree(c, function (n) { if (!n.answer && !n.children.length) empty.push(n); });
      });
      if (empty.length === 1) target = empty[0];
    }
  }
  if (!target) target = addChild(pick.node, false, true);
  window.getSelection().removeAllRanges();
  hideQuoteBar();
  insertQuote(target, pick);
});

// Add "quote" at the end of a box's input and remember where it came from
function insertQuote(target, pick) {
  var input = target.box.querySelector('.input');
  var current = promptText(input);
  var text = (current && !/\s$/.test(current) ? ' ' : '') + '"' + pick.text + '" ';
  input.focus();
  var r = document.createRange();
  r.selectNodeContents(input);
  r.collapse(false);
  var sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  document.execCommand('insertText', false, text);
  target.quoteChoices.push({ src: pick.node, at: pick.at, text: pick.text });
}

// The bar would drift away from moving text: hide it while the canvas moves
canvas.addEventListener('wheel', hideQuoteBar, { passive: true });
