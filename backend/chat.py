"""POST /api/chat: runs one node and streams the reply back as JSON lines.

Events, in order: switch/switched (while a model loads), status, then
thinking/content pieces and stats, then done (or error at any point)."""

import json
import time

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel

from config import CONSOLIDATE_RESERVE, CONTEXT_TOKENS, LLAMA_URL, MODELS
from llama import manager

router = APIRouter()


class ChatRequest(BaseModel):
    model: str
    # The branch's conversation, root first: [{"role": "user"|"assistant", "content": "..."}]
    messages: list[dict]
    system: str = ""       # the tree's system prompt; empty means none
    thinking: bool = True  # False: answer straight away


def build_messages(system: str, messages: list[dict]) -> list[dict]:
    """System prompt (if any) + the branch. Back-to-back turns with the same
    role are merged (a node that was never run leaves two user turns in a row)."""
    out = [{"role": "system", "content": system.strip()}] if system.strip() else []
    for m in messages:
        role = "assistant" if m.get("role") == "assistant" else "user"
        text = str(m.get("content", "")).strip()
        if not text:
            continue
        if out and out[-1]["role"] == role:
            out[-1]["content"] += "\n\n" + text
        else:
            out.append({"role": role, "content": text})
    return out


def chat_body(model_id: str, thinking: bool, messages: list[dict]) -> dict:
    """The request for llama-server. Only models with a thinking mode get the
    option to turn it off."""
    body = {"messages": messages, "stream": True, "stream_options": {"include_usage": True}}
    if MODELS[model_id].get("thinking") and not thinking:
        body["chat_template_kwargs"] = {"enable_thinking": False}
    return body


class Stats:
    """Speed and size numbers shown under each reply.
    - first token: time from sending the request to the first token of any
      kind (a thinking token counts), so it measures how fast the model starts
    - tokens/sec: generation speed (thinking + answer)
    - answer tokens: what this reply adds to the branch's context (thinking
      isn't sent back to the model on later turns)"""

    def __init__(self):
        self.sent = time.monotonic()
        self.first = None
        self.out_tokens = 0
        self.answer_tokens = 0
        self.last_sent = 0.0

    def token(self, is_answer: bool):
        if self.first is None:
            self.first = time.monotonic()
        self.out_tokens += 1  # llama-server sends one token per chunk
        if is_answer:
            self.answer_tokens += 1

    def due(self) -> bool:
        """Send a live update at most twice a second."""
        if time.monotonic() - self.last_sent > 0.5:
            self.last_sent = time.monotonic()
            return True
        return False

    def event(self, final: dict | None = None) -> dict:
        gen_secs = time.monotonic() - self.first if self.first else 0
        e = {
            "type": "stats",
            "ttft_ms": round((self.first - self.sent) * 1000) if self.first else None,
            "total_ms": round((time.monotonic() - self.sent) * 1000),
            "tokens_per_sec": round(self.out_tokens / gen_secs, 1) if gen_secs > 0.5 else None,
            "prompt_tokens": None,
            "output_tokens": self.out_tokens,
            "answer_tokens": self.answer_tokens,
            "n_ctx": manager.n_ctx,
            "final": bool(final),
        }
        if final:  # llama-server's own totals from the last chunk
            usage = final.get("usage") or {}
            timings = final.get("timings") or {}
            e["prompt_tokens"] = usage.get("prompt_tokens")
            e["output_tokens"] = usage.get("completion_tokens", self.out_tokens)
            if timings.get("predicted_per_second"):
                e["tokens_per_sec"] = round(timings["predicted_per_second"], 1)
        return e


def line(event: dict) -> str:
    return json.dumps(event) + "\n"


@router.post("/api/chat")
async def chat(req: ChatRequest, request: Request):
    if req.model not in MODELS:
        return JSONResponse({"error": f"Unknown model {req.model}"}, status_code=400)
    messages = build_messages(req.system, req.messages)
    if not messages or messages[-1]["role"] != "user":
        return JSONResponse({"error": "Nothing to send"}, status_code=400)

    async def stream():
        thinking = req.thinking and bool(MODELS[req.model].get("thinking"))
        switching = manager.needs_switch(req.model)
        if switching:  # the page shows a "Switching to …" popup until "switched"
            yield line({"type": "switch", "model": req.model, "label": MODELS[req.model]["label"]})
        try:
            await manager.acquire(req.model)
        except Exception as e:
            if switching:
                yield line({"type": "switched"})
            yield line({"type": "error", "text": str(e)})
            return
        if switching:
            yield line({"type": "switched"})
        try:
            yield line({"type": "status", "text": "Thinking…" if thinking else "Writing…"})
            stats = Stats()
            body = chat_body(req.model, req.thinking, messages)
            async with httpx.AsyncClient(timeout=None) as client:
                async with client.stream("POST", f"{LLAMA_URL}/v1/chat/completions", json=body) as r:
                    if r.status_code != 200:
                        detail = (await r.aread()).decode(errors="replace")[:500]
                        yield line({"type": "error", "text": f"Model error: {detail}"})
                        return
                    async for raw in r.aiter_lines():
                        if await request.is_disconnected():
                            return  # Stop was pressed; closing the stream stops the model
                        if not raw.startswith("data: "):
                            continue
                        if raw[6:] == "[DONE]":
                            break
                        chunk = json.loads(raw[6:])
                        if chunk.get("usage") or chunk.get("timings"):
                            yield line(stats.event(final=chunk))
                        choices = chunk.get("choices") or []
                        delta = choices[0].get("delta", {}) if choices else {}
                        if delta.get("reasoning_content") or delta.get("content"):
                            stats.token(is_answer=bool(delta.get("content")))
                        if delta.get("reasoning_content"):
                            yield line({"type": "thinking", "text": delta["reasoning_content"]})
                        if delta.get("content"):
                            yield line({"type": "content", "text": delta["content"]})
                        if stats.due():
                            yield line(stats.event())
            yield line({"type": "done"})
        except httpx.HTTPError as e:
            yield line({"type": "error", "text": f"Lost connection to the model: {e}"})
        finally:
            await manager.release()

    return StreamingResponse(stream(), media_type="application/x-ndjson")


# ---- POST /api/label: a 2-4 word label for one box's query ----
# Uses whichever model is already loaded (it never loads or switches models).
# It streams, so when the page cancels (a chat message takes precedence) the
# model stops right away.

class LabelRequest(BaseModel):
    prompt: str              # the labelling instruction
    question: str            # the box's query (replies aren't used)
    context: list[str] = []  # queries of the boxes above it, oldest first


@router.post("/api/label")
async def label(req: LabelRequest, request: Request):
    model_id = manager.model if manager.alive() and not manager.loading else None
    if not model_id:
        return JSONResponse({"error": "No model is loaded yet"}, status_code=409)
    text = ""
    earlier = [q.strip()[:400] for q in req.context if q.strip()]
    if earlier:
        text = "Earlier queries (context only):\n" + "\n".join("- " + q for q in earlier) + "\n\n"
    text += "Query to label: " + req.question.strip()[:1500]
    body = chat_body(model_id, False, [{"role": "system", "content": req.prompt},
                                       {"role": "user", "content": text}])
    body["max_tokens"] = 24
    out = ""
    async with httpx.AsyncClient(timeout=None) as client:
        async with client.stream("POST", f"{LLAMA_URL}/v1/chat/completions", json=body) as r:
            async for raw in r.aiter_lines():
                if await request.is_disconnected():
                    return JSONResponse({"error": "cancelled"}, status_code=499)
                if not raw.startswith("data: ") or raw[6:] == "[DONE]":
                    continue
                choices = json.loads(raw[6:]).get("choices") or []
                if choices:
                    out += choices[0].get("delta", {}).get("content") or ""
    # Keep it to at most four plain words
    words = [w.strip("\"'.,:;!?*`#()[]") for w in out.split()]
    return {"label": " ".join([w for w in words if w][:4])}


# ---- POST /api/consolidate-check: does a consolidation fit in the context? ----
# Counts with the loaded model's tokenizer when one is running; otherwise it
# estimates (about 3 characters per token, on the safe side).

class CountRequest(BaseModel):
    system: str
    text: str


@router.post("/api/consolidate-check")
async def consolidate_check(req: CountRequest):
    limit = CONTEXT_TOKENS - CONSOLIDATE_RESERVE
    tokens, exact = None, False
    if manager.alive() and not manager.loading:
        try:
            async with httpx.AsyncClient(timeout=30) as client:
                r = await client.post(f"{LLAMA_URL}/tokenize",
                                      json={"content": req.system + "\n\n" + req.text})
                tokens = len(r.json()["tokens"]) + 20  # + the chat template's markers
                exact = True
        except (httpx.HTTPError, KeyError, ValueError):
            tokens = None
    if tokens is None:
        tokens = (len(req.system) + len(req.text)) // 3 + 20
    return {"tokens": tokens, "limit": limit, "context": CONTEXT_TOKENS,
            "fits": tokens <= limit, "exact": exact}
