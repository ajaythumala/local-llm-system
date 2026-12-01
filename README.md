# Local LLM System

A canvas of branching conversations with local models. Each box is one
question; its children continue the conversation, and each branch only sees
its own path from the first box. Runs fully on this Mac with llama.cpp.

## Setup (once)

```bash
brew install llama.cpp          # runs the models
cd backend
uv sync                         # Python packages
uv run hf download google/gemma-4-12B-it-qat-q4_0-gguf gemma-4-12b-it-qat-q4_0.gguf --local-dir models/gemma-4-12b
uv run hf download unsloth/Qwen3.5-9B-GGUF Qwen3.5-9B-UD-Q4_K_XL.gguf --local-dir models/qwen3.5-9b
```

## Run

```bash
backend/run.sh
```

This is the only thing to start. It opens http://127.0.0.1:8000/ and loads
Gemma. Only one model fits in memory, so the backend swaps models when a box
asks for the other one. Control+C stops everything, including the model.

## Layout

```
backend/
  run.sh       start the app
  server.py    the app: serves the page, /api/models
  chat.py      /api/chat: sends a branch to the model, streams the reply
  llama.py     starts, stops and swaps llama-server
  spaces.py    /api/spaces: saved canvases
  config.py    ports, models, default system prompt
frontend/
  index.html, styles.css
  js/          config, canvas, text, status, node, quotes, labels, spaces (plain scripts, loaded in that order)
  vendor/      marked, KaTeX, DOMPurify (bundled so it works offline)
spaces/        your saved canvases (not in git)
settings.json  your edited default prompt (not in git)
```

## Spaces

Each space is a whole canvas: every box, its text and pasted text, answers,
thinking, settings, positions, and the pan/zoom. They live in
`spaces/<name>-<id>/space.json`. The page saves by itself, gently: it writes
only after the canvas stops changing for a moment and never when nothing
changed. Deleting a space moves its folder to the macOS Trash.

## General Instructions (system prompt)

The first box of each tree has an editable "General Instructions" section; every box in that
tree sends it (empty = none). New trees start with the default prompt: edit
it with the "Default General Instructions" button (top right). Your version is saved in
`settings.json` (not in git); "Reset to original" goes back to
`DEFAULT_SYSTEM_PROMPT` in `backend/config.py`.

## Zoomed-out labels

Zoom out far enough and each box shows just a 2-4 word label. Labels are
made automatically by the loaded model: right after a reply finishes, as many
as fit in the idle time you left before your last message (based on the
average time one label takes). Sending a message stops labelling at once;
finished labels are kept. Click a label to type your own (clear it to go back
to automatic). The gear (bottom right, next to the zoom %) sets the
labelling prompt and the zoom level, saved in `settings.json`.

## Adding a model

1. Download its `.gguf` into `backend/models/`.
2. Add an entry to `MODELS` in `backend/config.py`: a `label`, the `path`, and
   `thinking: True` only if its thinking mode can be switched on and off.
   The page picks it up by itself.

## Testing next to a running copy

```bash
cd backend && PORT=8001 LLAMA_PORT=8091 PRELOAD=0 SPACES_DIR=/tmp/test-spaces SETTINGS_FILE=/tmp/test-settings.json uv run server.py
```
