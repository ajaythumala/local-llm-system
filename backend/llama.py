"""Runs llama-server. Only one model fits in memory, so this keeps a single
llama-server going and swaps it when a request asks for another model."""

import asyncio
import contextlib
import subprocess

import httpx

from config import COMMON_ARGS, LLAMA_PORT, LLAMA_URL, LOAD_TIMEOUT, LOG_DIR, MODELS


class ModelManager:
    def __init__(self):
        self.proc: subprocess.Popen | None = None
        self.model: str | None = None    # id of the model in llama-server
        self.loading: str | None = None  # id of a model being loaded
        self.n_ctx: int | None = None    # its context window, in tokens
        self.active = 0                  # replies streaming right now
        self.lock = asyncio.Lock()
        self.idle = asyncio.Condition()

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def needs_switch(self, model_id: str) -> bool:
        return self.model != model_id or not self.alive() or self.loading is not None

    def status(self) -> dict:
        loaded = self.model if self.alive() and not self.loading else None
        return {
            "loaded": loaded,
            "loaded_label": MODELS[loaded]["label"] if loaded else None,
            "loading": self.loading,
            "loading_label": MODELS[self.loading]["label"] if self.loading else None,
        }

    async def acquire(self, model_id: str):
        """Make sure `model_id` is loaded and count one reply as running.
        Call release() when the reply is done."""
        async with self.lock:
            if self.model != model_id or not self.alive():
                async with self.idle:  # let replies from the old model finish
                    await self.idle.wait_for(lambda: self.active == 0)
                await self._stop()
                self.loading = model_id
                try:
                    await self._start(model_id)
                finally:
                    self.loading = None
            self.active += 1

    async def release(self):
        async with self.idle:
            self.active -= 1
            self.idle.notify_all()

    async def _start(self, model_id: str):
        cfg = MODELS[model_id]
        if not cfg["path"].exists():
            raise RuntimeError(f"Model file not found: {cfg['path']}")
        LOG_DIR.mkdir(exist_ok=True)
        log = open(LOG_DIR / "llama-server.log", "w")
        self.proc = subprocess.Popen(
            ["llama-server", "-m", str(cfg["path"]), *COMMON_ARGS, *cfg["args"],
             "--host", "127.0.0.1", "--port", str(LLAMA_PORT)],
            stdout=log, stderr=subprocess.STDOUT)
        self.model = model_id
        async with httpx.AsyncClient() as client:
            for _ in range(LOAD_TIMEOUT * 2):
                if self.proc.poll() is not None:
                    self.model = None
                    raise RuntimeError(
                        "llama-server stopped while loading. See backend/logs/llama-server.log")
                with contextlib.suppress(httpx.HTTPError):
                    if (await client.get(f"{LLAMA_URL}/health", timeout=2)).status_code == 200:
                        with contextlib.suppress(Exception):
                            props = (await client.get(f"{LLAMA_URL}/props", timeout=5)).json()
                            self.n_ctx = props["default_generation_settings"]["n_ctx"]
                        return
                await asyncio.sleep(0.5)
        await self._stop()
        raise RuntimeError("The model took too long to load.")

    async def _stop(self):
        if self.alive():
            self.proc.terminate()
            try:
                await asyncio.to_thread(self.proc.wait, 15)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None
        self.model = None

    def stop_now(self):
        """Stop llama-server when the app shuts down."""
        if self.alive():
            self.proc.terminate()
            with contextlib.suppress(subprocess.TimeoutExpired):
                self.proc.wait(10)


def kill_leftover_server():
    """A llama-server left over from a crashed run would hold the port."""
    subprocess.run(["pkill", "-f", f"llama-server.*--port {LLAMA_PORT}"], capture_output=True)


manager = ModelManager()
