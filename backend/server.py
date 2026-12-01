"""The app: serves the canvas page and the API.

  GET  /api/models  models you can pick, which one is loaded, default system prompt
  POST /api/chat    run one node (see chat.py)
  /api/spaces/...   saved canvases (see spaces.py)

Run it with:  uv run server.py   (or ./run.sh, which also opens the page)
"""

import asyncio
import contextlib
import json
import os
import socket

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import chat
import spaces
from config import (DEFAULT_CONSOLIDATE_PROMPT, DEFAULT_LABEL_PROMPT, DEFAULT_LABEL_ZOOM, DEFAULT_MODEL, DEFAULT_SYSTEM_PROMPT,
                    FRONTEND, HOST, MODELS, PORT, PRELOAD, SETTINGS_FILE)
from llama import kill_leftover_server, manager


@contextlib.asynccontextmanager
async def lifespan(app):
    kill_leftover_server()

    async def preload():  # load the default model now so the first Play is quick
        with contextlib.suppress(Exception):
            await manager.acquire(DEFAULT_MODEL)
            await manager.release()

    task = asyncio.create_task(preload()) if PRELOAD else None
    yield
    if task:
        task.cancel()
    manager.stop_now()


app = FastAPI(lifespan=lifespan)
# Lets the page also work when opened straight from the file (origin "null")
app.add_middleware(CORSMiddleware, allow_origins=["null"], allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def always_fresh(request, call_next):
    """Make the browser check for newer page files on every load, so a plain
    reload always picks up changes (unchanged files still come from cache)."""
    response = await call_next(request)
    if not request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-cache"
    return response


app.include_router(chat.router)
app.include_router(spaces.router)


def load_settings() -> dict:
    try:
        return json.loads(SETTINGS_FILE.read_text())
    except (OSError, ValueError):
        return {}


def default_system() -> str:
    """The saved default prompt, or the built-in one from config.py."""
    text = load_settings().get("default_system")
    return text if isinstance(text, str) else DEFAULT_SYSTEM_PROMPT


@app.get("/api/models")
def list_models():
    return {
        "models": [{"id": k, "label": v["label"], "thinking": bool(v.get("thinking"))}
                   for k, v in MODELS.items()],
        "default_system": default_system(),
        **manager.status(),
    }


@app.get("/api/default-system")
def get_default_system():
    return {"text": default_system(), "builtin": DEFAULT_SYSTEM_PROMPT}


class DefaultSystem(BaseModel):
    text: str | None = None  # None goes back to the built-in prompt


def save_settings(settings: dict):
    tmp = SETTINGS_FILE.with_suffix(".tmp")  # write whole, then swap in
    tmp.write_text(json.dumps(settings, ensure_ascii=False, indent=1))
    os.replace(tmp, SETTINGS_FILE)


@app.put("/api/default-system")
def put_default_system(body: DefaultSystem):
    settings = load_settings()
    if body.text is None:
        settings.pop("default_system", None)
    else:
        settings["default_system"] = body.text
    save_settings(settings)
    return get_default_system()


# Zoomed-out labels: the labelling prompt and the zoom level they appear below
@app.get("/api/label-settings")
def get_label_settings():
    s = load_settings()
    return {"prompt": s.get("label_prompt", DEFAULT_LABEL_PROMPT),
            "zoom": s.get("label_zoom", DEFAULT_LABEL_ZOOM),
            "builtin_prompt": DEFAULT_LABEL_PROMPT, "builtin_zoom": DEFAULT_LABEL_ZOOM}


class LabelSettings(BaseModel):
    prompt: str
    zoom: float


@app.put("/api/label-settings")
def put_label_settings(body: LabelSettings):
    settings = load_settings()
    settings["label_prompt"] = body.prompt
    settings["label_zoom"] = max(0.05, min(1.0, body.zoom))
    save_settings(settings)
    return get_label_settings()


# Consolidate: the default prompt (None goes back to the built-in one)
@app.get("/api/consolidate-prompt")
def get_consolidate_prompt():
    text = load_settings().get("consolidate_prompt")
    return {"text": text if isinstance(text, str) else DEFAULT_CONSOLIDATE_PROMPT,
            "builtin": DEFAULT_CONSOLIDATE_PROMPT}


@app.put("/api/consolidate-prompt")
def put_consolidate_prompt(body: DefaultSystem):
    settings = load_settings()
    if body.text is None:
        settings.pop("consolidate_prompt", None)
    else:
        settings["consolidate_prompt"] = body.text
    save_settings(settings)
    return get_consolidate_prompt()


@app.get("/")
def index():
    return FileResponse(FRONTEND / "index.html")


app.mount("/", StaticFiles(directory=FRONTEND), name="frontend")


def port_in_use(port: int) -> bool:
    with socket.socket() as sock:
        return sock.connect_ex((HOST, port)) == 0


if __name__ == "__main__":
    # A second copy would stop the model the running copy is using
    if port_in_use(PORT):
        print(f"Already running: open http://{HOST}:{PORT}/")
        raise SystemExit(0)
    print(f"Open http://{HOST}:{PORT}/")
    uvicorn.run(app, host=HOST, port=PORT)
