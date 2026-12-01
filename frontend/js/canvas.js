// The infinite canvas
// Pan and zoom, dragging, tree layout and spacing, ghost boxes for adding nodes.

function applyView() {
  // translate3d keeps the whole world on its own GPU layer
  world.style.transform =
    'translate3d(' + view.x + 'px,' + view.y + 'px,0) scale(' + view.scale + ')';
  if (typeof updateLabelView === 'function') updateLabelView(); // zoom % and labels
  if (typeof checkKeptLine === 'function') checkKeptLine(); // a zoom ends the kept line
}

// ---- Smooth view updates ----
// Wheel and drag events can arrive many times per frame. We only change
// the numbers right away and draw once per frame. While the view is
// moving, the world is marked "moving" so the browser just slides the
// already-drawn picture instead of redrawing every box. When it settles,
// the mark is removed so text is redrawn sharp at the new zoom.
var frameQueued = false;
var zoomGoal = null; // { scale, cx, cy } that the zoom eases toward
var settleTimer = null;

function requestView() {
  quietGhost(); // no add-node previews while the canvas moves
  if (!world.classList.contains('moving')) world.classList.add('moving');
  clearTimeout(settleTimer);
  settleTimer = setTimeout(function () { world.classList.remove('moving'); }, 160);
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(viewFrame);
}

function viewFrame() {
  frameQueued = false;
  if (zoomGoal) {
    // Ease a share of the way toward the goal each frame, keeping the
    // point under the cursor still
    var next = view.scale * Math.pow(zoomGoal.scale / view.scale, 0.35);
    var done = Math.abs(Math.log(next / zoomGoal.scale)) < 0.002;
    if (done) next = zoomGoal.scale;
    var before = toWorld(zoomGoal.cx, zoomGoal.cy);
    view.scale = next;
    view.x = zoomGoal.cx - before.x * next;
    view.y = zoomGoal.cy - before.y * next;
    if (done) zoomGoal = null;
    else requestView();
  }
  applyView();
}

function toWorld(clientX, clientY) {
  return {
    x: (clientX - view.x) / view.scale,
    y: (clientY - view.y) / view.scale
  };
}

// Drag helper: calls onMove(dx, dy) with screen-pixel deltas
function startDrag(e, onMove, onEnd) {
  e.preventDefault();
  e.stopPropagation();
  hideGhost();
  var lastX = e.clientX;
  var lastY = e.clientY;
  var target = e.currentTarget;
  target.setPointerCapture(e.pointerId);

  function move(ev) {
    quietGhost();
    onMove(ev.clientX - lastX, ev.clientY - lastY);
    lastX = ev.clientX;
    lastY = ev.clientY;
  }
  function up() {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', up);
    target.removeEventListener('pointercancel', up);
    if (onEnd) onEnd();
  }
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
}

// Pan: drag on empty space
canvas.addEventListener('pointerdown', function (e) {
  var onGhost = e.target.closest('#ghost');
  if (e.target !== canvas && e.target !== world && !onGhost) return;
  if (e.button !== 0) return;
  canvas.classList.add('panning');
  var moved = 0;
  // A shown ghost means the pointer is in its hover area (which also
  // covers the gap between the node and the ghost), so a click anywhere
  // there counts
  var ghostAction = ghost.classList.contains('hidden') ? null : ghost.action;
  dragging = true;
  hideGhost();
  startDrag(e, function (dx, dy) {
    moved += Math.abs(dx) + Math.abs(dy);
    view.x += dx;
    view.y += dy;
    requestView();
  }, function () {
    dragging = false;
    canvas.classList.remove('panning');
    // A plain click (no drag) on a ghost box creates the node it shows
    if (ghostAction && moved < 4) {
      lastGhostClick = Date.now();
      ghostAction();
    }
  });
});

// Two-finger scroll pans. Option (Alt) + two-finger scroll zooms around the cursor.
// (A trackpad pinch arrives as ctrl + wheel, so it zooms too.)
canvas.addEventListener('wheel', function (e) {
  var zooming = e.altKey || e.ctrlKey;
  e.preventDefault(); // also stops the browser's own page zoom
  if (zooming) {
    var delta = e.deltaY || e.deltaX;
    // A mouse wheel sends big jumps; cap them so one notch is a gentle zoom
    delta = Math.max(-25, Math.min(25, delta));
    var factor = Math.exp(-delta * 0.01);
    var base = zoomGoal ? zoomGoal.scale : view.scale;
    zoomGoal = {
      scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, base * factor)),
      cx: e.clientX,
      cy: e.clientY
    };
  } else {
    view.x -= e.deltaX;
    view.y -= e.deltaY;
  }
  requestView();
}, { passive: false });

// Lines between parent and child nodes live in one SVG layer behind the boxes
var SVG_NS = 'http://www.w3.org/2000/svg';
var lines = document.createElementNS(SVG_NS, 'svg');
lines.setAttribute('class', 'lines');
world.appendChild(lines);

// ---- Ghost boxes: hover empty space to add a branch ----
// Beside the leftmost / rightmost child of a node, and below a node that has
// an answer but no children (a finished reply normally gets its follow-up
// box automatically). The ghost fades away from its parent; one click adds it.
var dragging = false;
var lastGhostClick = 0;
var ghostLayer = document.createElementNS(SVG_NS, 'svg'); // drawn above the boxes
ghostLayer.setAttribute('class', 'lines ghost-layer');
world.appendChild(ghostLayer);
var ghostLine = document.createElementNS(SVG_NS, 'path');
ghostLine.setAttribute('class', 'ghost-line hidden');
ghostLayer.appendChild(ghostLine);
var ghostParent = null; // the box a shown ghost belongs to (gets highlighted)
var ghost = document.createElement('div');
ghost.id = 'ghost';
ghost.className = 'hidden';
ghost.innerHTML = '<div class="ghost-hint">' + PLUS_ICON + '<span></span></div>';
world.appendChild(ghost);
ghost.action = null;

function hideGhost() {
  if (!ghost.classList.contains('hidden')) ghost.classList.add('hidden');
  ghost.action = null;
  ghostLine.classList.add('hidden');
  if (ghostParent) ghostParent.box.classList.remove('ghost-parent');
  ghostParent = null;
  lightPlus(null);
}

// Dashed connector from the parent to `box`, and a highlight on the parent:
// whose new box this will be
function showGhostLine(parent, box) {
  ghostLine.setAttribute('d', linePath(parent.state, box));
  ghostLine.classList.remove('hidden');
  if (ghostParent) ghostParent.box.classList.remove('ghost-parent');
  ghostParent = parent;
  parent.box.classList.add('ghost-parent');
}

// Where a spot's + sits (its top middle), as a zero-width box for linePath.
// The numbers match .side-plus in styles.css.
function plusTop(spot) {
  var st = spot.plusOf.state;
  if (spot.plus === 'bottom') return { x: st.x + st.w / 2, y: st.y + st.h + 12, w: 0 };
  return { x: spot.plus === 'left' ? st.x - 19 : st.x + st.w + 19, y: st.y + 62, w: 0 };
}

// The + a shown preview belongs to is lit up with it
var litPlus = null;
function lightPlus(el) {
  if (litPlus) litPlus.classList.remove('lit');
  litPlus = el;
  if (el) el.classList.add('lit');
}

// Panning, zooming or dragging hides the ghost and keeps it off until things
// have been still for a moment; then the next mouse move can show it again
var ghostQuietUntil = 0;
function quietGhost() {
  ghostQuietUntil = performance.now() + 150;
  hideGhost();
}

// Run finished: add the empty follow-up box below. It takes the keyboard
// unless you're typing somewhere else.
function addFollowUp(node) {
  var active = document.activeElement;
  var free = !active || active === document.body || node.box.contains(active);
  var child = addChild(node, false, true);
  if (free) child.box.querySelector('.input').focus();
}

// at: where among the children it goes (default: first if first, else last)
function addChild(parent, first, quiet, at) {
  hideGhost();
  var child = createBox(0, 0, NODE_W, NODE_H, parent, quiet);
  if (at == null && first) at = 0;
  if (at != null) parent.children.splice(at, 0, parent.children.pop());
  parent.refreshStats(); // shows its "delete all below" X
  relayout(parent);
  return child;
}

function inRect(p, r) {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

// Would a box cover this preview? Then it isn't shown; the + still works.
function isCovered(g) {
  var hit = false;
  roots.forEach(function (root) {
    eachInSubtree(root, function (n) {
      var st = n.state;
      if (g.x < st.x + st.w && st.x < g.x + g.w && g.y < st.y + st.h && st.y < g.y + g.h) hit = true;
    });
  });
  return hit;
}

// Every ghost spot on the canvas: where it would draw, where hovering
// shows it, which way it fades, and what a click does
function ghostSpots() {
  var spots = [];
  roots.forEach(function (root) {
    eachInSubtree(root, function (n) {
      var st = n.state;
      if (!n.children.length) {
        // A box with an answer but nothing below it (say its follow-up box
        // was deleted): a ghost child right below
        if (!hasContent(n)) return;
        var top = st.y + st.h + V_GAP;
        var gx = st.x + st.w / 2 - NODE_W / 2;
        var left = Math.min(gx, st.x), right = Math.max(gx + NODE_W, st.x + st.w);
        spots.push({
          box: { x: gx, y: top, w: NODE_W, h: NODE_H },
          zone: { x: left, y: st.y + st.h, w: right - left, h: top + NODE_H - st.y - st.h },
          fade: 'down', label: n.isNote ? 'Continue note' : 'Continue conversation', parent: n, plusOf: n, plus: 'bottom',
          action: function () { addChild(n, false); }
        });
      } else {
        var a = n.children[0].state;
        var b = n.children[n.children.length - 1].state;
        var lx = a.x - GHOST_OFFSET - SIDE_GHOST_W;
        spots.push({
          box: { x: lx, y: a.y, w: SIDE_GHOST_W, h: NODE_H },
          zone: { x: lx, y: a.y, w: SIDE_GHOST_W + GHOST_OFFSET, h: NODE_H },
          fade: 'left', label: 'New branch', parent: n, plusOf: n.children[0], plus: 'left',
          action: function () { addChild(n, true); }
        });
        var rx = b.x + b.w + GHOST_OFFSET;
        spots.push({
          box: { x: rx, y: b.y, w: SIDE_GHOST_W, h: NODE_H },
          zone: { x: b.x + b.w, y: b.y, w: SIDE_GHOST_W + GHOST_OFFSET, h: NODE_H },
          fade: 'right', label: 'New branch', parent: n, plusOf: n.children[n.children.length - 1], plus: 'right',
          action: function () { addChild(n, false); }
        });
        // Between two children: a narrow preview filling the gap
        n.children.forEach(function (c, i) {
          if (!i) return;
          var prev = n.children[i - 1].state, cur = c.state;
          var gx = prev.x + prev.w + 8, gw = cur.x - 8 - gx;
          if (gw < 24) return;
          var top = Math.max(prev.y, cur.y);
          spots.push({
            box: { x: gx, y: top, w: gw, h: NODE_H },
            zone: { x: gx, y: top, w: gw, h: NODE_H },
            fade: 'mid', label: '', parent: n, plusOf: c, plus: 'left',
            action: function () { addChild(n, false, false, n.children.indexOf(c)); }
          });
        });
      }
    });
  });
  return spots;
}

canvas.addEventListener('pointermove', function (e) {
  if (dragging || e.buttons || performance.now() < ghostQuietUntil) return;
  if (world.classList.contains('labels')) { hideGhost(); return; } // none in the label view
  var overEmpty = e.target === canvas || e.target === world ||
    e.target.closest('#ghost') || e.target.closest('.side-plus');
  if (!overEmpty) { hideGhost(); return; }
  var p = toWorld(e.clientX, e.clientY);
  var plusEl = e.target.closest('.side-plus');
  var spot = ghostSpots().find(function (sp) {
    // On a +, it's always that +'s own spot
    if (plusEl) return sp.plusOf.box.contains(plusEl) && plusEl.classList.contains(sp.plus);
    return inRect(p, sp.zone) && !isCovered(sp.box);
  });
  if (!spot) { hideGhost(); return; }
  if (isCovered(spot.box)) { // no room for the preview: just a line to the +
    hideGhost();
    showGhostLine(spot.parent, plusTop(spot));
    return;
  }
  ghost.style.left = spot.box.x + 'px';
  ghost.style.top = spot.box.y + 'px';
  ghost.style.width = spot.box.w + 'px';
  ghost.style.height = spot.box.h + 'px';
  ghost.className = 'fade-' + spot.fade;
  ghost.querySelector('span').textContent = spot.label;
  ghost.action = spot.action;
  showGhostLine(spot.parent, spot.box);
  lightPlus(spot.plusOf.box.querySelector('.side-plus.' + spot.plus));
});
canvas.addEventListener('pointerleave', hideGhost);

// Create a box on double-click in empty space
canvas.addEventListener('dblclick', function (e) {
  if (e.target.closest('.box') || e.target.closest('#ghost') || e.target.closest('.quote-links')) return;
  // The first click of a double-click on a ghost already added a node
  if (Date.now() - lastGhostClick < 600) return;
  var p = toWorld(e.clientX, e.clientY);
  var root = createBox(p.x - NODE_W / 2, p.y - NODE_H / 2, NODE_W, NODE_H, null);
  roots.push(root);
  moveToFreeSpot(root);
});

// A curve from the bottom middle of box a to the top middle of box b
function linePath(a, b) {
  var x1 = a.x + a.w / 2, y1 = a.y + a.h;
  var x2 = b.x + b.w / 2, y2 = b.y;
  var mid = (y1 + y2) / 2;
  return 'M' + x1 + ',' + y1 + ' C' + x1 + ',' + mid + ' ' + x2 + ',' + mid + ' ' + x2 + ',' + y2;
}

function updateLine(node) {
  if (!node.parent || !node.line) return;
  node.line.setAttribute('d', linePath(node.parent.state, node.state));
}

// Tree layout by contour packing: siblings go left to right, and each one
// slides left until its boxes would touch boxes already placed at the same
// real height (boxes vary in height). Boxes with the same parent keep
// SIB_GAP apart; boxes of different parents keep the larger COUSIN_GAP,
// so it stays clear which parent a branch belongs to.
var SIB_GAP = 80;     // between boxes with the same parent (room for the + hints on both sides)
var COUSIN_GAP = 120; // between boxes of different parents
var GHOST_OFFSET = 44; // a side preview starts this far from its box (just past the +)
var SIDE_GHOST_W = 240; // side previews are narrower than the box they create
var V_GAP = 80; // space between a node and its children

function rootOf(node) {
  while (node.parent) node = node.parent;
  return node;
}

// Work out each child's offset (c._dx) from its parent's centre, and return
// every box in the subtree relative to this node's centre and top
function packSubtree(node) {
  var placed = [], offs = [];
  node.children.forEach(function (c, i) {
    var boxes = packSubtree(c), off = i === 0 ? 0 : -Infinity;
    boxes.forEach(function (b) {
      placed.forEach(function (a) {
        if (a.t < b.b && b.t < a.b) {
          var g = a.p === b.p ? SIB_GAP : COUSIN_GAP;
          off = Math.max(off, a.r + g - b.l);
        }
      });
    });
    if (off === -Infinity) off = offs[i - 1];
    offs.push(off);
    boxes.forEach(function (b) {
      placed.push({ l: b.l + off, r: b.r + off, t: b.t, b: b.b, p: b.p });
    });
  });
  var mid = offs.length ? (offs[0] + offs[offs.length - 1]) / 2 : 0;
  var top = node.state.h + V_GAP;
  node.children.forEach(function (c, i) { c._dx = offs[i] - mid; });
  var out = [{ l: -node.state.w / 2, r: node.state.w / 2, t: 0, b: node.state.h, p: node.parent }];
  placed.forEach(function (a) {
    out.push({ l: a.l - mid, r: a.r - mid, t: a.t + top, b: a.b + top, p: a.p });
  });
  return out;
}

function placeAt(node, centerX, top) {
  node.state.x = centerX - node.state.w / 2;
  node.state.y = top;
  node.place();
  var childTop = top + node.state.h + V_GAP;
  node.children.forEach(function (c) { placeAt(c, centerX + c._dx, childTop); });
}

function layoutAt(node, centerX, top) {
  packSubtree(node);
  placeAt(node, centerX, top);
}

// Re-lay the whole tree, keeping the root where it is,
// then push any other trees out of its way
// Show the faint + beside every child: one on the left of each (a new branch
// goes in just before it) and one on the right of the last
function refreshSidePluses() {
  roots.forEach(function (r) {
    eachInSubtree(r, function (n) {
      var sibs = n.parent ? n.parent.children : null;
      n.setSidePlus(!!sibs, !!sibs && sibs[sibs.length - 1] === n,
                    hasContent(n) && !n.children.length);
    });
  });
}

// A box something can continue from: a chat box with an answer, or a note with text
function hasContent(n) {
  return n.isNote ? !!n.prompt().trim() : !!n.answer;
}

function relayout(node) {
  var root = rootOf(node);
  layoutAt(root, root.state.x + root.state.w / 2, root.state.y);
  pushOthersAway(root);
  refreshSidePluses();
}

function eachInSubtree(node, fn) {
  fn(node);
  node.children.forEach(function (c) { eachInSubtree(c, fn); });
}

// ---- Keeping trees apart ----
var roots = [];      // one entry per tree
var TREE_GAP = 80;   // minimum space between two trees (room for the + hints)
var PLUS_ROOM = 40;  // room for the + button under a node

function treeBounds(root) {
  var b = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  eachInSubtree(root, function (n) {
    var st = n.state;
    b.left = Math.min(b.left, st.x);
    b.top = Math.min(b.top, st.y);
    b.right = Math.max(b.right, st.x + st.w);
    b.bottom = Math.max(b.bottom, st.y + st.h + PLUS_ROOM);
  });
  return b;
}

// Trees closer than TREE_GAP count as overlapping (the 0.5px slack
// ignores tiny rounding errors after a push)
function overlaps(a, b) {
  var g = TREE_GAP - 0.5;
  return a.left < b.right + g && b.left < a.right + g &&
         a.top < b.bottom + g && b.top < a.bottom + g;
}

function shiftTree(root, dx, dy) {
  eachInSubtree(root, function (n) {
    n.state.x += dx;
    n.state.y += dy;
    n.place();
  });
}

// Move other trees out of the way of `fixed`. Trees that get moved can
// push further trees in turn. `fixed` itself never moves.
function pushOthersAway(fixed) {
  var queue = [fixed];
  var steps = 0;
  while (queue.length && steps++ < 500) {
    var t = queue.shift();
    var tb = treeBounds(t);
    roots.forEach(function (o) {
      if (o === t || o === fixed) return;
      var ob = treeBounds(o);
      if (!overlaps(tb, ob)) return;
      // Smallest move that clears t, in one of four directions
      var moves = [
        { dx: tb.right + TREE_GAP - ob.left, dy: 0 },
        { dx: tb.left - TREE_GAP - ob.right, dy: 0 },
        { dx: 0, dy: tb.bottom + TREE_GAP - ob.top },
        { dx: 0, dy: tb.top - TREE_GAP - ob.bottom }
      ];
      moves.sort(function (a, b) {
        return Math.abs(a.dx) + Math.abs(a.dy) - Math.abs(b.dx) - Math.abs(b.dy);
      });
      // Never push a tree into the one that started the pushing
      var fb = treeBounds(fixed);
      var move = moves.find(function (m) {
        return t === fixed || !overlaps(fb, {
          left: ob.left + m.dx, right: ob.right + m.dx,
          top: ob.top + m.dy, bottom: ob.bottom + m.dy
        });
      }) || moves[0];
      shiftTree(o, move.dx, move.dy);
      queue.push(o);
    });
  }
}

function isFree(root, dx, dy) {
  var b = treeBounds(root);
  b = { left: b.left + dx, right: b.right + dx, top: b.top + dy, bottom: b.bottom + dy };
  return roots.every(function (o) {
    return o === root || !overlaps(b, treeBounds(o));
  });
}

// Move a tree to the nearest spot where it touches no other tree
function moveToFreeSpot(root) {
  if (isFree(root, 0, 0)) return;
  var STEP = 20;
  for (var r = 1; r < 500; r++) {
    var best = null;
    for (var i = -r; i <= r; i++) {
      var ring = [[i, -r], [i, r], [-r, i], [r, i]];
      ring.forEach(function (c) {
        var d = c[0] * c[0] + c[1] * c[1];
        if ((!best || d < best.d) && isFree(root, c[0] * STEP, c[1] * STEP)) {
          best = { x: c[0], y: c[1], d: d };
        }
      });
    }
    if (best) {
      shiftTree(root, best.x * STEP, best.y * STEP);
      return;
    }
  }
}

// Remove a node and everything below it
function deleteNode(node) {
  node.children.slice().forEach(deleteNode);
  node.stop(); // a running reply is cancelled
  if (node.line) node.line.remove();
  node.box.remove();
  if (node.parent) {
    var list = node.parent.children;
    list.splice(list.indexOf(node), 1);
    node.parent.refreshStats(); // it may be the end of the conversation again
  }
}

applyView();

// The X on a box: remove just that box. Its parent adopts its children, in
// its place. If it was the first box of a tree, each child starts its own
// tree and keeps the deleted box's system prompt.
function deleteOnlyNode(node) {
  var parent = node.parent;
  var kids = node.children.slice();
  node.children = [];
  if (parent) {
    var list = parent.children;
    list.splice.apply(list, [list.indexOf(node), 1].concat(kids));
    kids.forEach(function (k) { k.parent = parent; });
    node.parent = null;
  } else {
    var system = node.systemPrompt();
    roots.splice.apply(roots, [roots.indexOf(node), 1].concat(kids));
    kids.forEach(function (k) {
      k.parent = null;
      if (k.line) { k.line.remove(); k.line = null; }
      k.makeRoot(system);
    });
  }
  node.stop();
  if (node.line) node.line.remove();
  node.box.remove();
  hideGhost();
  if (parent) {
    parent.refreshStats();
    relayout(parent);
  } else {
    kids.forEach(function (k) { relayout(k); });
  }
}

// The small X next to +: remove every box below this one (asks first if
// that's more than one box)
async function deleteAllChildren(node) {
  var count = 0;
  node.children.forEach(function (c) { eachInSubtree(c, function () { count++; }); });
  if (!count) return;
  if (count > 1) {
    var ok = await confirmDialog('Delete the <b>' + count + ' boxes</b> below this one?', 'Delete');
    if (!ok) return;
  }
  node.children.slice().forEach(deleteNode);
  node.refreshStats();
  relayout(node);
}

// ---- Selecting a box ----
// Clicking a box anywhere but a button selects it (purple halo); clicking
// empty canvas clears it. Enter on a selected box (when not typing) goes to
// its empty follow-up box, or makes a new one.
var selectedNode = null;

function selectNode(n) {
  if (selectedNode === n) return;
  if (selectedNode) selectedNode.box.classList.remove('selected');
  selectedNode = n;
  if (n) n.box.classList.add('selected');
}

document.addEventListener('pointerdown', function (e) {
  var boxEl = e.target.closest('.box');
  if (!boxEl) {
    // Empty canvas clears the selection; the top bars and windows don't
    if (e.target === canvas || e.target === world || e.target.closest('#ghost')) {
      selectNode(null);
      // Also stop typing in a box (its input halo goes away)
      var a = document.activeElement;
      if (a && a.closest && a.closest('.box')) a.blur();
    }
    return;
  }
  if (e.target.closest('button, select, .close, .width-handle')) return;
  roots.forEach(function (r) {
    eachInSubtree(r, function (n) { if (n.box === boxEl) selectNode(n); });
  });
}, true);

document.addEventListener('keydown', function (e) {
  if (e.key !== 'Enter' || !selectedNode || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  var a = document.activeElement;
  if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(a.tagName))) return;
  if (document.querySelector('.modal-backdrop')) return;
  if (quotePick.target) return; // picking text into an open quote: Tab keeps it
  var n = selectedNode;
  if (!n.box.isConnected) { selectNode(null); return; } // it was deleted
  e.preventDefault();
  var child = n.children.find(function (c) { return !c.answer && !promptText(c.box.querySelector('.input')).trim(); });
  if (!child) child = addChild(n, false, true);
  selectNode(child);
  child.box.querySelector('.input').focus();
});
