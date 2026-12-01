// Notes
// Option (Alt) + click on empty canvas makes a note: a box with just text,
// no model. It's a tree like the chat boxes: move it, change its width,
// "Continue note" below it and "New branch" beside its children, all the
// same way. Saved with the space.

function createNote(x, y, text, w) {
  var root = createBox(x, y, w || 320, NODE_H, null, text != null, { note: true });
  if (text) {
    var input = root.box.querySelector('.input');
    input.textContent = text;
    input.dispatchEvent(new Event('input'));
  }
  roots.push(root);
  relayout(root);
  return root;
}

// Option (Alt) + click on empty canvas: a new note there (instead of panning)
canvas.addEventListener('pointerdown', function (e) {
  if (!e.altKey || e.button !== 0) return;
  if (e.target !== canvas && e.target !== world && !e.target.closest('#ghost')) return;
  e.preventDefault();
  e.stopPropagation();
  hideGhost();
  var p = toWorld(e.clientX, e.clientY);
  createNote(p.x - 20, p.y - 20);
}, true);
