// Nodes
// A node (box): its input, controls, streaming reply, thinking, stats, and saving/restoring.

// The conversation a node sees: only its own path from the root.
// Each ancestor adds its question and (if it was run) its answer;
// sibling branches are never included.
function branchMessages(node) {
  var path = [];
  for (var n = node; n; n = n.parent) path.unshift(n);
  var messages = [];
  path.forEach(function (n) {
    messages.push({ role: 'user', content: n.prompt() });
    if (n !== node && n.answer) messages.push({ role: 'assistant', content: n.answer });
  });
  return messages;
}

// Command/Control+A inside an editable box selects just that box's text
document.addEventListener('keydown', function (e) {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'a') return;
  if (e.target.tagName === 'TEXTAREA') { e.preventDefault(); e.target.select(); return; }
  var box = e.target.closest && e.target.closest('.input, .system-text');
  if (!box) return;
  e.preventDefault();
  var range = document.createRange();
  range.selectNodeContents(box);
  var sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
});

// ---- Input text as saveable parts: typed text and pasted chunks ----
function inputParts(input) {
  var parts = [];
  var text = '';
  function flush() { if (text) { parts.push({ text: text }); text = ''; } }
  function walk(el) {
    el.childNodes.forEach(function (n) {
      if (n.nodeType === 3) {
        text += n.nodeValue.replace(/\u200B/g, '');
      } else if (n.nodeName === 'BR') {
        text += '\n';
      } else if (n.classList && n.classList.contains('quote-ghost')) {
        // a quote suggestion that wasn't accepted: not saved
      } else if (n.classList && n.classList.contains('chip')) {
        flush();
        parts.push({ pasted: n.pastedText });
      } else if (n.nodeName === 'SPAN') {
        walk(n); // inline, e.g. text picked from a reply
      } else {
        if (text && !text.endsWith('\n')) text += '\n';
        walk(n);
      }
    });
  }
  walk(input);
  flush();
  return parts;
}
function setInputParts(input, parts, onChange) {
  input.innerHTML = '';
  parts.forEach(function (p) {
    if (p.pasted != null) {
      input.appendChild(makeChip(p.pasted, onChange));
      input.appendChild(document.createTextNode('\u200B'));
    } else {
      input.appendChild(document.createTextNode(p.text || ''));
    }
  });
  onChange();
}

// Context % shows on the last node of a conversation: one whose children
// (if any) have no output yet. An empty child hasn't added to the context.
function isContextEnd(node) {
  return !node.children.some(function (c) { return c.answer; });
}

// ---- Consolidate Information: what the model is given ----
// An exchange as plain data: { q, a, kids }. Built from live boxes, or from
// the saved boxes a pending consolidation keeps hidden.
function liveExchange(n) {
  return { q: n.prompt().trim(), a: n.answer, kids: n.children.map(liveExchange) };
}
function partsText(parts) {
  var out = '';
  (parts || []).forEach(function (p) {
    if (p.pasted != null) {
      if (out && !out.endsWith('\n')) out += '\n';
      out += p.pasted + '\n';
    } else out += p.text || '';
  });
  return out;
}
function savedExchanges(list) { // saved boxes (parent: index, null = top) -> exchanges
  var made = [];
  var top = [];
  (list || []).forEach(function (d) {
    var ex = { q: partsText(d.input).trim(), a: (d.answer || '').trim(), kids: [] };
    (d.parent == null ? top : made[d.parent].kids).push(ex);
    made.push(ex);
  });
  return top;
}
function exchangeHasAnswer(ex) {
  return !!ex.a || ex.kids.some(exchangeHasAnswer);
}

// The text sent for a consolidation: earlier conversation (context only),
// the question, its original answer, then every follow-up below it in order.
// Empty or unanswered boxes at the ends of branches are left out.
function consolidationText(node, answer, kids) {
  var out = '';
  var above = [];
  for (var n = node.parent; n; n = n.parent) above.unshift(n);
  if (above.length) {
    out += '[Earlier conversation, for context only]\n';
    above.forEach(function (n) {
      out += 'User: ' + n.prompt().trim() + '\n';
      if (n.answer) out += 'Assistant: ' + n.answer + '\n';
      out += '\n';
    });
  }
  out += '[Question]\n' + node.prompt().trim() + '\n\n[Original answer]\n' + answer + '\n';
  var count = 0;
  var followUps = '';
  function walk(ex, parentNum) {
    if (!ex.q || !exchangeHasAnswer(ex)) return;
    var num = ++count;
    followUps += '\n#' + num + ' (' + (parentNum ? 'follows up on #' + parentNum : 'replies to the original answer') + ')\n' +
      'User: ' + ex.q + '\nAssistant: ' + (ex.a || '(no answer)') + '\n';
    ex.kids.forEach(function (k) { walk(k, num); });
  }
  kids.forEach(function (k) { walk(k, 0); });
  if (count) out += '\n[Follow-up exchanges]\n' + followUps;
  return { text: out, count: count };
}

// A small notice with one OK button
function noticeDialog(html) {
  return new Promise(function (resolve) {
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop confirm';
    backdrop.innerHTML = '<div class="modal"><div class="confirm-body"></div>' +
      '<div class="confirm-actions"><button class="cancel">OK</button></div></div>';
    backdrop.querySelector('.confirm-body').innerHTML = html;
    document.body.appendChild(backdrop);
    function done() {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve();
    }
    function onKey(e) { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); done(); } }
    backdrop.querySelector('.cancel').addEventListener('click', done);
    backdrop.addEventListener('pointerdown', function (e) { if (e.target === backdrop) done(); });
    document.addEventListener('keydown', onKey, true);
    backdrop.querySelector('.cancel').focus();
  });
}

// opts.note: a note box (just text, no model). A note's children are notes too.
function createBox(x, y, w, h, parent, restoring, opts) {
  var isNote = !!((opts && opts.note) || (parent && parent.isNote));
  if (isNote && parent && w === NODE_W) w = parent.state.w; // a new note is as wide as the one above
  var box = document.createElement('div');
  box.className = isNote ? 'box note-box' : 'box';
  var state = { x: x, y: y, w: w, h: h };
  var node = { box: box, state: state, parent: parent, children: [], line: null, isNote: isNote,
               uid: Math.random().toString(36).slice(2, 10) }; // lets a note's quote find its source

  if (parent) {
    node.line = document.createElementNS(SVG_NS, 'path');
    lines.appendChild(node.line);
    parent.children.push(node);
  }

  function place() {
    box.style.left = state.x + 'px';
    box.style.top = state.y + 'px';
    box.style.width = state.w + 'px';
    updateLine(node);
    node.children.forEach(updateLine);
    scheduleQuoteLinks(); // quote lines follow the boxes
  }
  node.place = place;

  var close = document.createElement('span');
  close.className = 'close';
  close.innerHTML = X_ICON;
  close.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  close.addEventListener('click', function () { deleteOnlyNode(node); });

  // Drag the right edge to make the node wider or narrower
  var widthHandle = document.createElement('div');
  widthHandle.className = 'width-handle';
  widthHandle.title = 'Drag to change width';

  // Editable area that grows with its text and can hold pasted-text chips
  var input = document.createElement('div');
  input.className = 'input empty';
  input.contentEditable = 'true';
  input.spellcheck = false;
  input.dataset.placeholder = isNote ? 'Note…' : 'Ask something…';

  var play = document.createElement('button');
  play.className = 'play hidden';
  play.innerHTML = SEND_ICON + '<span>Send</span>';

  // Model picker: each node keeps its own choice. A new child starts
  // with its parent's model.
  var model = document.createElement('select');
  model.className = 'model';
  model.title = 'Model for this node';
  fillModelOptions(model, parent ? parent.model.value : MODELS[0].id);
  node.model = model;

  // Root button: give this node's descendants (children, grandchildren,
  // ...) this node's model. Ancestors and other branches stay as they are.
  var rootBtn = document.createElement('button');
  rootBtn.className = 'root-btn';
  rootBtn.title = 'Use this model for everything below this node';
  rootBtn.innerHTML = ROOT_ICON;
  rootBtn.addEventListener('click', function () {
    eachInSubtree(node, function (n) {
      n.model.value = model.value;
      n.syncModel();
    });
  });

  var controls = document.createElement('div');
  controls.className = 'controls';
  // Model dropdown and root button share one box (still two buttons)
  var modelGroup = document.createElement('div');
  modelGroup.className = 'model-group';
  modelGroup.appendChild(model);
  modelGroup.appendChild(rootBtn);
  controls.appendChild(modelGroup);

  // Thinking on/off for this node. A new child starts like its parent.
  // node.thinkPref is what the user chose; node.thinking is what is
  // actually sent, which is always off for a model without thinking.
  var thinkToggle = document.createElement('button');
  thinkToggle.className = 'think-toggle';
  thinkToggle.innerHTML = '<span class="track"></span><span>Think</span>';
  node.thinkPref = parent ? parent.thinkPref : true;
  node.syncModel = function () {
    var supports = modelInfo(model.value).thinking;
    node.thinking = supports && node.thinkPref;
    thinkToggle.disabled = !supports;
    thinkToggle.classList.toggle('on', node.thinking);
    thinkToggle.title = !supports
      ? 'This model has no thinking mode'
      : node.thinking
        ? 'Thinking is on: better answers, slower. Click to turn off.'
        : 'Thinking is off: fast answers. Click to turn on.';
  };
  thinkToggle.addEventListener('click', function () {
    if (!modelInfo(model.value).thinking) return;
    node.thinkPref = !node.thinkPref;
    node.syncModel();
  });
  model.addEventListener('change', function () { node.syncModel(); });
  controls.appendChild(thinkToggle);

  // Consolidate Information: one box of buttons that opens when you hover
  // the small X below the box (Delete, Consolidate, Undo, Save, Edit)
  var consGroup = document.createElement('div');
  consGroup.className = 'cons-group';
  function consButton(cls, html, title) {
    var b = document.createElement('button');
    b.className = cls;
    b.innerHTML = html;
    b.title = title;
    consGroup.appendChild(b);
    return b;
  }
  var delBtn = consButton('cons-del', '<span>Delete</span>', 'Delete all boxes below this one');
  var consBtn = consButton('cons-btn', '<span>Consolidate</span>',
    'Consolidate: rewrite this answer using what the boxes below found out, keeping only what answers this question');
  var undoBtn = consButton('cons-undo', UNDO_ICON,
    'Undo the consolidation: bring back the old answer and the boxes below');
  var saveBtn = consButton('cons-save', CHECK_ICON,
    'Save the consolidation: the old answer and the boxes below are deleted for good');
  var editBtn = consButton('cons-edit', PENCIL_ICON,
    'Edit the consolidation prompt for this box');
  // Speed numbers sit on the reply's top line (beside Thinking, left of the copy button)
  var speedEl = document.createElement('div');
  speedEl.className = 'speed hidden';
  controls.appendChild(play); // Send sits on the right
  node.syncModel();

  var output = document.createElement('div');
  output.className = 'output';

  // Input and output each sit in a wrapper that also holds a copy button
  // The tree's system prompt, editable, only on the first node of a tree.
  // Every node in the tree sends this text as the system message.
  var systemBox = null;
  var systemText = null;
  var systemTouched = false;
  function addSystemBox(text) {
    systemBox = document.createElement('div');
    systemBox.className = 'system';
    var systemHead = document.createElement('button');
    systemHead.className = 'system-head';
    systemHead.title = 'General instructions (the system prompt) for this whole tree. Click to show or hide.';
    systemHead.innerHTML = CHEVRON_ICON + '<span>General Instructions</span><span class="preview"></span>';
    systemText = document.createElement('div');
    systemText.className = 'system-text';
    systemText.contentEditable = 'true';
    systemText.spellcheck = false;
    systemBox.appendChild(systemHead);
    systemBox.appendChild(systemText);
    var updatePreview = function () {
      var t = systemText.textContent.trim();
      systemHead.querySelector('.preview').textContent = t ? t.split('\n')[0] : '(none)';
      if (!t && systemText.innerHTML) systemText.innerHTML = ''; // shows the empty hint
    };
    node.setSystem = function (t) {
      systemText.textContent = t || '';
      updatePreview();
    };
    node.systemPrompt = function () { return promptText(systemText).trim(); };
    node.fillDefaultSystem = function () {
      if (!systemTouched && defaultSystem !== null && !systemText.textContent) node.setSystem(defaultSystem);
    };
    systemHead.addEventListener('click', function () {
      systemBox.classList.toggle('open');
      if (systemBox.classList.contains('open')) systemText.focus();
    });
    systemText.addEventListener('input', function () { systemTouched = true; updatePreview(); });
    // Paste as plain text
    systemText.addEventListener('paste', function (e) {
      e.preventDefault();
      var t = (e.clipboardData || window.clipboardData).getData('text/plain');
      if (t) insertAtCaret(systemText, document.createTextNode(t.replace(/\r\n?/g, '\n')));
      systemTouched = true;
      updatePreview();
    });
    systemBox.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    node.setSystem(text);
    if (inputField.parentNode === box) box.insertBefore(systemBox, inputField);
  }
  // A child whose parent was deleted becomes the first node of its own
  // tree; it gets a General Instructions box with the deleted node's text
  node.makeRoot = function (text) {
    if (systemBox || isNote) return;
    addSystemBox(text);
    systemTouched = true;
  };

  var inputField = document.createElement('div');
  inputField.className = 'field';
  inputField.appendChild(input);
  inputField.appendChild(makeCopyButton('Copy input', function () {
    return promptText(input); // includes the full text behind any "Pasted text" tag
  }));

  // Status line above the reply: loading, thinking, stopped, errors
  var status = document.createElement('div');
  status.className = 'status hidden';

  // Collapsible "Thinking" section: click to show or hide what the model thought
  var think = document.createElement('div');
  think.className = 'think hidden';
  var thinkHead = document.createElement('button');
  thinkHead.className = 'think-head';
  var thinkBody = document.createElement('div');
  thinkBody.className = 'think-body';
  think.appendChild(thinkHead);
  think.appendChild(thinkBody);
  var rawThinking = '';
  var thinkQueued = false;
  function renderThinking() {
    thinkQueued = false;
    thinkBody.innerHTML = rawThinking ? renderMarkdown(rawThinking) : '';
  }
  function queueThinking() {
    // Only redraw while it's open; opening it draws the latest text
    if (thinkQueued || !think.classList.contains('open')) return;
    thinkQueued = true;
    requestAnimationFrame(renderThinking);
  }
  thinkHead.addEventListener('click', function () {
    think.classList.toggle('open');
    if (think.classList.contains('open')) renderThinking();
  });
  function setThinkHead(text, busy) {
    thinkHead.innerHTML = (busy ? '<span class="spinner"></span>' : '') + CHEVRON_ICON;
    thinkHead.appendChild(document.createTextNode(text));
  }

  var outputField = document.createElement('div');
  outputField.className = 'field output-field hidden';
  outputField.appendChild(speedEl);
  outputField.appendChild(think);
  outputField.appendChild(status);
  outputField.appendChild(output);

  // Stats under the reply: speed on every node, context use on leaf nodes
  var statsEl = document.createElement('div');
  statsEl.className = 'stats hidden';
  outputField.appendChild(statsEl);
  node.stats = null;
  function fmtNum(n) { return n.toLocaleString('en-US'); }
  node.refreshStats = function () {
    node.syncConsolidate();
    var st = node.stats;
    statsEl.classList.toggle('hidden', !st);
    speedEl.classList.toggle('hidden', !st);
    if (!st) return;
    var speed = [];
    if (st.total_ms != null) {
      speed.push('<span class="stat" title="Total time from sending to the end of the reply">Total ' +
        (st.total_ms / 1000).toFixed(1) + 's</span>');
    }
    if (st.ttft_ms != null) {
      speed.push('<span class="stat" title="Time until the model produced its first token (time to first token; thinking counts)">TTFT ' +
        (st.ttft_ms / 1000).toFixed(2) + 's</span>');
    }
    if (st.tokens_per_sec != null) {
      speed.push('<span class="stat" title="Generation speed, in tokens per second">' + st.tokens_per_sec.toFixed(1) + ' t/s</span>');
    }
    speedEl.innerHTML = speed.join('');
    speedEl.classList.toggle('hidden', !speed.length);
    var parts = [];
    // Context use only on leaf nodes: this branch's conversation so far
    // (system prompt + every question and answer on the path) vs the window
    if (isContextEnd(node) && st.prompt_tokens != null && st.n_ctx) {
      var used = st.prompt_tokens + st.answer_tokens;
      var pct = used / st.n_ctx * 100;
      var cls = pct >= 90 ? 'full' : pct >= 70 ? 'warn' : '';
      parts.push('<span class="stat" title="' + fmtNum(used) + ' of ' + fmtNum(st.n_ctx) +
        ' tokens in this branch\'s context window">Context ' +
        (pct < 1 ? pct.toFixed(1) : Math.round(pct)) + '% ' +
        '<span class="ctx-bar ' + cls + '"><span style="width:' + Math.min(100, pct).toFixed(1) + '%"></span></span>' +
        ' ' + fmtNum(used) + ' / ' + fmtNum(st.n_ctx) + '</span>');
    }
    statsEl.innerHTML = parts.join('');
    statsEl.classList.toggle('hidden', !parts.length);
  };
  outputField.appendChild(makeCopyButton('Copy output', function () {
    return rawAnswer; // the original Markdown, not the rendered text
  }));

  // Small X next to +: deletes everything below this node
  var kidsX = document.createElement('button');
  kidsX.className = 'kids-x hidden';
  kidsX.innerHTML = X_ICON;
  kidsX.title = 'Delete all boxes below this one';
  kidsX.addEventListener('click', function () { deleteAllChildren(node); });
  delBtn.addEventListener('click', function () { deleteAllChildren(node); });
  // The X and, on hover, the button box in its place. While a consolidation
  // waits for Undo or Save, the buttons stay open.
  var kidsTools = document.createElement('div');
  kidsTools.className = 'kids-tools hidden';
  kidsTools.appendChild(kidsX);
  kidsTools.appendChild(consGroup);

  // Faint + hints beside the first and last child of a parent. Hovering
  // there shows the "New branch" preview, which is what you click.
  var leftPlus = document.createElement('div');
  leftPlus.className = 'side-plus left hidden';
  leftPlus.innerHTML = PLUS_ICON;
  var rightPlus = document.createElement('div');
  rightPlus.className = 'side-plus right hidden';
  rightPlus.innerHTML = PLUS_ICON;
  // Same hint below a box with an answer and nothing under it ("Continue conversation")
  var bottomPlus = document.createElement('div');
  bottomPlus.className = 'side-plus bottom hidden';
  bottomPlus.innerHTML = PLUS_ICON;
  // The + hints also work as buttons (a fallback to the hover previews)
  leftPlus.title = rightPlus.title = 'New branch';
  bottomPlus.title = 'Continue conversation';
  [leftPlus, rightPlus, bottomPlus].forEach(function (el) {
    el.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  });
  // A new branch just before or after this box, among its siblings
  leftPlus.addEventListener('click', function () {
    addChild(node.parent, false, false, node.parent.children.indexOf(node));
  });
  rightPlus.addEventListener('click', function () {
    addChild(node.parent, false, false, node.parent.children.indexOf(node) + 1);
  });
  bottomPlus.addEventListener('click', function () { addChild(node, false); });
  node.setSidePlus = function (left, right, bottom) {
    leftPlus.classList.toggle('hidden', !left);
    rightPlus.classList.toggle('hidden', !right);
    bottomPlus.classList.toggle('hidden', !bottom || !!node.consolidation); // the buttons sit there
  };

  // Clicking or typing inside these should not move the box or pan the canvas
  [input, controls, outputField, kidsTools, widthHandle].forEach(function (el) {
    el.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  });

  function inputChanged() {
    var text = promptText(input);
    var hasChip = !!input.querySelector('.chip');
    // Clear leftover <br> so the placeholder shows when empty
    if (!hasChip && text.replace(/\n/g, '') === '') input.innerHTML = '';
    input.classList.toggle('empty', input.innerHTML === '');
    play.classList.toggle('hidden', !running && text.trim() === '');
  }
  input.addEventListener('input', inputChanged);
  input.addEventListener('input', function () { scheduleQuoteLinks(); });
  node.quoteLinks = [];   // quotes in this box that came from an earlier reply
  node.quoteChoices = []; // suggestions you accepted (which reply, where)
  attachQuotes(node, input);

  // Pasting: long text becomes a chip, short text goes in as plain text
  input.addEventListener('paste', function (e) {
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text/plain');
    if (!text) return;
    text = text.replace(/\r\n?/g, '\n');
    var long = text.length > PASTE_CHIP_CHARS ||
               text.split('\n').length > PASTE_CHIP_LINES;
    if (long) {
      insertAtCaret(input, makeChip(text, inputChanged));
      // A zero-width space after the chip gives the caret a place to sit
      insertAtCaret(input, document.createTextNode('\u200B'));
    } else {
      insertAtCaret(input, document.createTextNode(text));
    }
    inputChanged();
  });

  node.prompt = function () { return promptText(input); };

  // ---- Running the node against the real model ----
  var running = false;
  var controller = null;
  node.answer = ''; // the model's last full reply, used as context by children

  function setStatus(text, kind) {
    status.className = 'status' + (kind ? ' ' + kind : '') + (text ? '' : ' hidden');
    status.innerHTML = kind === 'busy' ? '<span class="spinner"></span>' : '';
    status.appendChild(document.createTextNode(text || ''));
  }

  function setRunning(on) {
    running = on;
    node.syncConsolidate();
    play.classList.toggle('stop', on);
    play.innerHTML = on ? STOP_ICON + '<span>Stop</span>' : SEND_ICON + '<span>Send</span>';
    play.title = on ? 'Stop the reply' : 'Send (Control+Enter)';
    if (!on) inputChanged();
  }

  var rawAnswer = '';
  var renderQueued = false;
  function renderAnswer() {
    renderQueued = false;
    output.innerHTML = rawAnswer ? renderMarkdown(rawAnswer) : '';
    scheduleQuoteLinks(); // highlights inside this reply need redrawing
  }
  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(renderAnswer);
  }

  // cons: null for a normal reply, or { text, count } for a consolidation
  async function run(cons) {
    if (running || isNote) return; // notes have no model
    if (promptText(input).trim() === '') return;
    beforeRun = node.getSaveData(); // what gets saved until this reply finishes
    linkQuotes(node);
    labelsOnSend(); // a chat message takes precedence over labelling
    if (!node.labelManual && node.labelFor !== promptText(input).trim()) node.label = null; // edited: label again later
    node.answer = '';
    rawAnswer = '';
    output.innerHTML = '';
    rawThinking = '';
    thinkBody.innerHTML = '';
    node.stats = null;
    node.refreshStats();
    if (node.parent) node.parent.refreshStats(); // this child has no output for now
    think.className = 'think hidden';
    outputField.classList.remove('hidden');
    var busyText = cons ? 'Consolidating ' + cons.count + (cons.count === 1 ? ' follow-up' : ' follow-ups') + '…' : null;
    setStatus(busyText || 'Sending…', 'busy');
    setRunning(true);
    controller = new AbortController();
    var thinkingStarted = 0;
    var gotContent = false;
    var failed = false;
    function endThinking() {
      if (thinkingStarted && !gotContent) {
        var secs = Math.max(1, Math.round((Date.now() - thinkingStarted) / 1000));
        setThinkHead('Thought for ' + secs + 's', false);
      }
    }
    try {
      var res = await fetch(API_BASE + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model.value,
          thinking: node.thinking,
          messages: cons ? [{ role: 'user', content: cons.text }] : branchMessages(node),
          system: cons ? cons.system : rootOf(node).systemPrompt()
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        var err = await res.json().catch(function () { return {}; });
        throw new Error(err.error || ('Backend error ' + res.status));
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        var lines = buffer.split('\n');
        buffer = lines.pop();
        lines.forEach(function (line) {
          if (!line) return;
          var ev = JSON.parse(line);
          if (ev.type === 'switch') {
            showSwitch(ev.label);
            setStatus('Switching to ' + ev.label + '…', 'busy');
          } else if (ev.type === 'switched') {
            hideSwitch();
            pollStatus();
          } else if (ev.type === 'status') {
            setStatus(busyText || ev.text, 'busy');
          } else if (ev.type === 'thinking') {
            if (!thinkingStarted) {
              thinkingStarted = Date.now();
              think.classList.remove('hidden');
              setStatus('');
              setThinkHead('Thinking…', true);
            }
            rawThinking += ev.text;
            queueThinking();
          } else if (ev.type === 'content') {
            if (!gotContent) {
              endThinking();
              gotContent = true;
              setStatus('');
            }
            rawAnswer += ev.text;
            queueRender();
          } else if (ev.type === 'stats') {
            node.stats = ev;
            node.refreshStats();
          } else if (ev.type === 'error') {
            failed = true;
            setStatus(ev.text, 'error');
          }
        });
      }
      endThinking();
      if (!failed && !gotContent) setStatus('The model gave no answer.', 'error');
    } catch (e) {
      endThinking();
      failed = true;
      if (e.name === 'AbortError') {
        setStatus('Stopped.', 'muted');
      } else if (e instanceof TypeError) {
        setStatus("Can't reach the backend. Start it with backend/run.sh", 'error');
      } else {
        setStatus(e.message, 'error');
      }
    }
    hideSwitch();
    renderAnswer();
    node.answer = rawAnswer.trim();
    if (cons) {
      controller = null;
      setRunning(false);
      if (failed || !node.answer) showOutput(beforeRun); // keep the answer it had; the status says why
      else consolidated(cons);
      return;
    }
    if (node.parent) node.parent.refreshStats(); // a child with output takes over the context %
    // A finished reply gets an empty follow-up box below it (once)
    if (!failed && node.answer && !node.children.length) addFollowUp(node);
    if (!failed && node.answer) labelsOnReply(node); // label in the time you usually leave
    controller = null;
    setRunning(false);
  }

  // ---- Consolidate Information ----
  // node.consolidation, while one waits for Undo or Save, keeps what it
  // replaced: the old answer (answer, thinking, stats) and the boxes that
  // were below it (saved the same way as a space). It's saved with the space.
  node.consolidation = null;
  node.consolidatePrompt = null; // this box's own prompt (from Edit); null: the default
  node.isRunning = function () { return running; };

  function showOutput(d) { // show a saved answer (from a space, or one being brought back)
    rawAnswer = d.answer || '';
    node.answer = rawAnswer.trim();
    rawThinking = d.thinking || '';
    outputField.classList.toggle('hidden', !(rawAnswer || rawThinking));
    if (rawThinking) {
      think.className = 'think' + (d.thinkOpen ? ' open' : '');
      setThinkHead(d.thinkLabel || 'Thought', false);
      renderThinking();
    } else {
      think.className = 'think hidden';
      thinkBody.innerHTML = '';
    }
    renderAnswer();
    node.stats = d.stats || null;
    node.refreshStats();
  }

  node.syncConsolidate = function () {
    var pending = !!node.consolidation;
    consBtn.disabled = running || !node.answer;
    consBtn.classList.toggle('busy', running && !!consRunning);
    undoBtn.disabled = saveBtn.disabled = running || !pending;
    consGroup.classList.toggle('pending', pending);
    delBtn.disabled = !node.children.length;
    kidsX.classList.remove('hidden');
    kidsTools.classList.toggle('hidden', !node.children.length && !pending);
    kidsTools.classList.toggle('pending', pending);
  };

  function pendingNote() {
    var c = node.consolidation;
    if (!c) return;
    var boxes = c.children.length;
    setStatus('Consolidated, not saved yet. Undo brings back the old answer' +
      (boxes ? ' and the ' + boxes + (boxes === 1 ? ' box' : ' boxes') + ' below it' : '') +
      '. Save keeps this one for good.', 'muted');
  }

  function savedBelow() { // the boxes below this one, saved the same way as a space
    var list = [];
    var ids = new Map();
    node.children.forEach(function (c) {
      eachInSubtree(c, function (n) {
        ids.set(n, list.length);
        var d = n.getSaveData();
        d.parent = n.parent === node ? null : ids.get(n.parent);
        list.push(d);
      });
    });
    return list;
  }
  function restoreBelow(list) {
    var made = [];
    list.forEach(function (d) {
      var p = d.parent == null ? node : made[d.parent];
      var n = createBox(d.x, d.y, d.w || NODE_W, NODE_H, p, true, { note: d.note });
      n.loadSaveData(d);
      made.push(n);
    });
    made.forEach(function (n) { n.refreshStats(); });
  }

  var consRunning = null;
  async function consolidate() {
    if (running || !node.answer) return;
    var below = false;
    node.children.forEach(function (c) { eachInSubtree(c, function (n) { if (n.isRunning()) below = true; }); });
    // Already consolidated and not saved: start again from the old answer and
    // the hidden boxes (e.g. after editing the prompt)
    var c = node.consolidation;
    if (!c && below) {
      await noticeDialog('A box below this one is still answering. Wait for it to finish, then consolidate.');
      return;
    }
    var answer = c ? (c.answer || '').trim() : node.answer;
    var kids = c ? savedExchanges(c.children) : node.children.map(liveExchange);
    var built = consolidationText(node, answer, kids);
    if (!built.count) {
      await noticeDialog('There are no answered follow-ups below this box, so there is nothing to consolidate.');
      return;
    }
    if (consolidateDefault === null) await loadConsolidateDefault();
    built.system = node.consolidatePrompt || consolidateDefault || '';
    // Too big for the model's context: don't do it
    var check = null;
    try {
      var res = await fetch(API_BASE + '/api/consolidate-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ system: built.system, text: built.text })
      });
      check = await res.json();
    } catch (e) {
      setStatus("Can't reach the backend. Start it with backend/run.sh", 'error');
      outputField.classList.remove('hidden');
      return;
    }
    if (!check.fits) {
      await noticeDialog('<b>Too long to consolidate.</b><br><br>This box and the ' + built.count +
        ' follow-ups below it come to about <b>' + check.tokens.toLocaleString('en-US') + ' tokens</b>. ' +
        'With room left for the new answer, the model can take at most ' + check.limit.toLocaleString('en-US') +
        ' (its context is ' + check.context.toLocaleString('en-US') + '). Nothing was changed.');
      return;
    }
    consRunning = built;
    await run(built);
    consRunning = null;
    node.syncConsolidate();
  }

  // A consolidation finished: hide the old answer and the boxes below,
  // keeping them until Undo or Save
  function consolidated(cons) {
    // The context % would describe the consolidation, not this branch
    if (node.stats) { node.stats.prompt_tokens = null; node.refreshStats(); }
    if (!node.consolidation) {
      node.consolidation = {
        answer: beforeRun.answer, thinking: beforeRun.thinking, thinkLabel: beforeRun.thinkLabel,
        thinkOpen: beforeRun.thinkOpen, stats: beforeRun.stats, children: savedBelow()
      };
      node.children.slice().forEach(deleteNode);
    }
    pendingNote();
    node.syncConsolidate();
    node.refreshStats();
    if (node.parent) node.parent.refreshStats();
    relayout(node);
  }

  async function undoConsolidation() {
    var c = node.consolidation;
    if (!c || running) return;
    // Boxes added below the consolidated answer go away (ask if they have anything in them)
    var added = 0;
    node.children.forEach(function (k) {
      eachInSubtree(k, function (n) { if (n.answer || n.prompt().trim()) added++; });
    });
    if (added) {
      var ok = await confirmDialog('Undo the consolidation?<br><br>The <b>' + added +
        (added === 1 ? ' box' : ' boxes') + '</b> you added below it since will be deleted.', 'Undo');
      if (!ok || node.consolidation !== c) return;
    }
    node.children.slice().forEach(deleteNode);
    node.consolidation = null;
    setStatus('');
    showOutput(c);
    restoreBelow(c.children);
    node.syncConsolidate();
    node.refreshStats();
    if (node.parent) node.parent.refreshStats();
    relayout(node);
    scheduleQuoteLinks();
  }

  function saveConsolidation() {
    if (!node.consolidation || running) return;
    node.consolidation = null; // the old answer and boxes are gone for good
    setStatus('');
    node.syncConsolidate();
  }

  async function editConsolidatePrompt() {
    var data = await getJson('/api/consolidate-prompt');
    if (!data) return;
    consolidateDefault = data.text;
    openPromptWindow({
      title: 'Consolidation prompt for this box',
      sub: node.consolidatePrompt ? 'This box has its own prompt.' : 'Now the default. Changes here are for this box only.',
      text: node.consolidatePrompt || data.text,
      builtin: data.text,
      resetLabel: 'Use the default',
      onSave: async function (value) {
        node.consolidatePrompt = value.trim() && value !== consolidateDefault ? value : null;
      },
      extra: node.answer && !running ? { label: 'Save and consolidate', onClick: consolidate } : null
    });
  }

  consBtn.addEventListener('click', consolidate);
  undoBtn.addEventListener('click', undoConsolidation);
  saveBtn.addEventListener('click', saveConsolidation);
  editBtn.addEventListener('click', editConsolidatePrompt);

  // Play starts a reply; while it runs the same button is Stop.
  // Play again reruns the prompt from scratch and replaces the output.
  function togglePlay() {
    if (running) { if (controller) controller.abort(); }
    else run();
  }
  play.addEventListener('click', togglePlay);
  // Control+Enter or Command+Enter runs the node.
  // On a Mac, Control+Enter can make the system open the right-click
  // menu instead of sending the key to the page. So we also catch that
  // menu: if it opens from the keyboard (no mouse click just before)
  // while Control is held, we block the menu and run instead.
  var ctrlHeld = false;
  var lastPointerDown = 0;
  var lastRun = 0;
  function runOnce() {
    if (Date.now() - lastRun < 300) return; // key + menu can both fire
    lastRun = Date.now();
    togglePlay(); // same as clicking Play / Stop
  }
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Control') ctrlHeld = true;
    if ((e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter') &&
        (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      runOnce();
    }
  });
  input.addEventListener('keyup', function (e) {
    if (e.key === 'Control') ctrlHeld = false;
  });
  input.addEventListener('blur', function () { ctrlHeld = false; });
  input.addEventListener('pointerdown', function () { lastPointerDown = Date.now(); });
  input.addEventListener('contextmenu', function (e) {
    var fromMouse = Date.now() - lastPointerDown < 500;
    if (!fromMouse && (ctrlHeld || e.ctrlKey)) {
      e.preventDefault();
      runOnce();
    }
  });

  // ---- Saving and restoring this node (for spaces) ----
  var beforeRun = null;
  node.stop = function () { if (controller) controller.abort(); };
  node.getSaveData = function () {
    var d = {
      x: Math.round(state.x * 10) / 10,
      y: Math.round(state.y * 10) / 10,
      w: Math.round(state.w * 10) / 10,
      input: inputParts(input),
      model: model.value,
      thinkPref: node.thinkPref,
      system: systemBox ? node.systemPrompt() : undefined,
      systemOpen: systemBox ? systemBox.classList.contains('open') : undefined,
      answer: rawAnswer,
      thinking: rawThinking,
      thinkLabel: rawThinking ? thinkHead.textContent : '',
      thinkOpen: think.classList.contains('open'),
      stats: node.stats ? Object.assign({}, node.stats) : null,
      quotes: node.quoteLinks.length ? node.quoteLinks.slice() : undefined,
      label: node.label || undefined,
      labelFor: node.label ? node.labelFor : undefined,
      labelPrompt: node.label ? node.labelPrompt : undefined,
      labelV: node.label ? LABEL_VERSION : undefined,
      labelManual: node.labelManual || undefined, // typed by you: never replaced
      note: isNote || undefined,
      uid: node.uid,
      consolidation: node.consolidation || undefined, // waiting for Undo or Save
      consolidatePrompt: node.consolidatePrompt || undefined
    };
    if (running && beforeRun) {
      // Mid-reply: keep saving the last finished reply, not partial text
      ['answer', 'thinking', 'thinkLabel', 'thinkOpen', 'stats'].forEach(function (k) {
        d[k] = beforeRun[k];
      });
    }
    return d;
  };
  node.loadSaveData = function (d) {
    state.x = d.x; state.y = d.y; state.w = d.w || NODE_W;
    if (d.uid) node.uid = d.uid;
    setInputParts(input, d.input || [], inputChanged);
    fillModelOptions(model, d.model);
    node.thinkPref = d.thinkPref !== false;
    if (systemBox) {
      // Spaces saved before this existed get the default prompt
      if (typeof d.system === 'string') { systemTouched = true; node.setSystem(d.system); }
      else node.fillDefaultSystem();
      systemBox.classList.toggle('open', !!d.systemOpen);
    }
    node.syncModel();
    showOutput(d);
    node.consolidation = d.consolidation || null;
    node.consolidatePrompt = d.consolidatePrompt || null;
    pendingNote();
    node.syncConsolidate();
    node.quoteLinks = d.quotes || [];
    node.labelManual = !!d.labelManual;
    var current = node.labelManual || d.labelV === LABEL_VERSION; // older automatic labels are made again
    node.label = current ? d.label || null : null; // zoomed-out label and the query it describes
    node.labelFor = current ? d.labelFor || null : null;
    node.labelPrompt = current ? d.labelPrompt || null : null;
    place();
  };


  // Move
  box.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    world.appendChild(box); // bring to front
    startDrag(e, function (dx, dy) {
      // Dragging any node moves its whole tree, so the tree's
      // spacing stays intact and siblings never overlap
      shiftTree(rootOf(node), dx / view.scale, dy / view.scale);
    }, function () {
      pushOthersAway(rootOf(node));
    });
  });

  // Width
  widthHandle.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    startDrag(e, function (dx) {
      state.w = Math.max(MIN_W, state.w + dx / view.scale);
      relayout(node);
    });
  });

  // Height follows the content. Whenever the box's height changes
  // (typing, pasting, output appearing, text re-wrapping after a width
  // change), store it and re-space the tree.
  new ResizeObserver(function () {
    var h = box.offsetHeight;
    if (h && h !== state.h) {
      state.h = h;
      relayout(node);
    }
  }).observe(box);

  node.syncConsolidate();
  box.appendChild(close);
  if (!parent && !isNote) addSystemBox(defaultSystem || '');
  if (isNote) {
    node.systemPrompt = function () { return ''; };
    // "Continue note" shows below a note once it has text
    input.addEventListener('input', function () { refreshSidePluses(); });
  }
  if (systemBox) box.appendChild(systemBox);
  box.appendChild(inputField);
  box.appendChild(controls);
  box.appendChild(outputField);
  box.appendChild(kidsTools);
  box.appendChild(leftPlus);
  box.appendChild(rightPlus);
  box.appendChild(bottomPlus);
  box.appendChild(widthHandle);
  world.appendChild(box);
  place();
  if (!restoring) input.focus();
  return node;
}
