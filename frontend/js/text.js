// Text helpers
// Pasted-text chips, copy buttons, and Markdown + math rendering.

// ---- Pasted text ----
// A paste longer than this becomes a "Pasted text" chip instead of
// filling the input. Shorter pastes go in as normal text.
var PASTE_CHIP_CHARS = 300;
var PASTE_CHIP_LINES = 4;

function describeText(text) {
  var lines = text.split('\n').length;
  return lines > 1 ? lines + ' lines' : text.length + ' chars';
}

// The full prompt held in an input: typed text plus pasted chunks
function promptText(input) {
  var out = '';
  function walk(el) {
    el.childNodes.forEach(function (n) {
      if (n.nodeType === 3) {
        out += n.nodeValue.replace(/\u200B/g, '');
      } else if (n.nodeName === 'BR') {
        out += '\n';
      } else if (n.classList && n.classList.contains('quote-ghost')) {
        // a quote suggestion that wasn't accepted: not part of the text
      } else if (n.classList && n.classList.contains('chip')) {
        if (out && !out.endsWith('\n')) out += '\n';
        out += n.pastedText + '\n';
      } else if (n.nodeName === 'SPAN') {
        walk(n); // inline, e.g. text picked from a reply
      } else {
        // A new line typed with Enter can show up as a <div>
        if (out && !out.endsWith('\n')) out += '\n';
        walk(n);
      }
    });
  }
  walk(input);
  return out;
}

function openTextWindow(text) {
  var backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  var modal = document.createElement('div');
  modal.className = 'modal';
  var head = document.createElement('div');
  head.className = 'modal-head';
  var title = document.createElement('span');
  title.className = 'modal-title';
  title.textContent = 'Pasted text';
  var size = document.createElement('span');
  size.className = 'modal-size';
  size.textContent = describeText(text) + ' · ' + text.length + ' characters';
  var close = document.createElement('span');
  close.className = 'close';
  close.title = 'Close';
  close.innerHTML = X_ICON;
  var body = document.createElement('pre');
  body.className = 'modal-body';
  body.textContent = text;
  head.appendChild(title);
  head.appendChild(size);
  head.appendChild(close);
  modal.appendChild(head);
  modal.appendChild(body);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  function shut() {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); shut(); }
  }
  close.addEventListener('click', shut);
  backdrop.addEventListener('pointerdown', function (e) {
    if (e.target === backdrop) shut();
  });
  document.addEventListener('keydown', onKey, true);
}

function makeChip(text, onChange) {
  var chip = document.createElement('span');
  chip.className = 'chip';
  chip.contentEditable = 'false';
  chip.pastedText = text;
  chip.title = 'Click to see the full text';
  chip.innerHTML = CLIP_ICON + '<span>Pasted text</span>';
  var size = document.createElement('span');
  size.className = 'chip-size';
  size.textContent = describeText(text);
  var x = document.createElement('span');
  x.className = 'chip-x';
  x.title = 'Remove';
  x.innerHTML = X_ICON;
  chip.appendChild(size);
  chip.appendChild(x);
  chip.addEventListener('mousedown', function (e) { e.preventDefault(); });
  chip.addEventListener('click', function (e) {
    e.stopPropagation();
    if (e.target.closest('.chip-x')) {
      chip.remove();
      onChange();
    } else {
      openTextWindow(text);
    }
  });
  return chip;
}

// Put a node at the caret inside `input` (or at the end if the caret is elsewhere)
function insertAtCaret(input, el) {
  var sel = window.getSelection();
  var range;
  if (sel.rangeCount && input.contains(sel.getRangeAt(0).startContainer)) {
    range = sel.getRangeAt(0);
    range.deleteContents();
  } else {
    range = document.createRange();
    range.selectNodeContents(input);
    range.collapse(false);
  }
  range.insertNode(el);
  range.setStartAfter(el);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).catch(function () { fallbackCopy(text); });
  }
  fallbackCopy(text);
  return Promise.resolve();
}
function fallbackCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

// A small copy button; getText() gives what to copy when clicked
function makeCopyButton(title, getText) {
  var btn = document.createElement('button');
  btn.className = 'copy';
  btn.title = title;
  btn.innerHTML = COPY_ICON;
  var timer = null;
  btn.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  btn.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep typing focus
  btn.addEventListener('click', function () {
    copyText(getText()).then(function () {
      btn.classList.add('copied');
      btn.innerHTML = CHECK_ICON;
      clearTimeout(timer);
      timer = setTimeout(function () {
        btn.classList.remove('copied');
        btn.innerHTML = COPY_ICON;
      }, 1200);
    });
  });
  return btn;
}

// ---- Markdown + math ----
// $…$ and \(…\) are inline math; $$…$$ and \[…\] are display math.
function escapeHtml(t) {
  return t.replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

function renderMath(tex, display) {
  try {
    // data-tex keeps the source, so quotes can match "$...$" as written
    return '<span data-tex="' + escapeHtml(tex) + '">' +
      katex.renderToString(tex, { displayMode: display, throwOnError: false }) + '</span>';
  } catch (e) {
    return '<span class="math-error">' + escapeHtml(tex) + '</span>';
  }
}
marked.use({
  gfm: true,
  breaks: true,
  extensions: [
    {
      name: 'mathBlock',
      level: 'block',
      start: function (src) { var m = src.match(/\$\$|\\\[/); return m ? m.index : undefined; },
      tokenizer: function (src) {
        var m = /^\$\$([\s\S]+?)\$\$/.exec(src) || /^\\\[([\s\S]+?)\\\]/.exec(src);
        if (m) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
      },
      renderer: function (t) { return renderMath(t.text, true); }
    },
    {
      name: 'mathInline',
      level: 'inline',
      start: function (src) { var m = src.match(/\$|\\\(/); return m ? m.index : undefined; },
      tokenizer: function (src) {
        var m = /^\$\$([\s\S]+?)\$\$/.exec(src);
        if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true };
        m = /^\$(?!\s)((?:\\.|[^\\$\n])+?)\$(?!\d)/.exec(src) || /^\\\(([\s\S]+?)\\\)/.exec(src);
        if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim() };
      },
      renderer: function (t) { return renderMath(t.text, !!t.display); }
    }
  ]
});
function renderMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text));
}

