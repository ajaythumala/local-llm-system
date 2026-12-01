"""Settings: paths, ports, the models you can pick, and the default system prompt."""

import os
from pathlib import Path

HERE = Path(__file__).parent
FRONTEND = HERE.parent / "frontend"
LOG_DIR = HERE / "logs"
# One folder per space, each holding space.json
SPACES_DIR = Path(os.environ.get("SPACES_DIR", HERE.parent / "spaces"))
# Your own settings, such as an edited default prompt (not in git)
SETTINGS_FILE = Path(os.environ.get("SETTINGS_FILE", HERE.parent / "settings.json"))

# Environment variables let a separate test copy run next to the real one
HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", 8000))  # the API and the web page
LLAMA_PORT = int(os.environ.get("LLAMA_PORT", 8090))  # internal llama-server
LLAMA_URL = f"http://{HOST}:{LLAMA_PORT}"
PRELOAD = os.environ.get("PRELOAD", "1") != "0"  # load the default model at start

# To add a model: download its .gguf into models/ and add an entry here.
#   label:    name shown in the page's dropdown
#   path:     the .gguf file
#   thinking: True if its thinking mode can be switched on and off
#             (the page disables the Think switch otherwise)
#   args:     extra llama-server flags for this model
MODELS = {
    "gemma-4-12b": {
        "label": "Gemma 4 12B",
        "path": HERE / "models/gemma-4-12b/gemma-4-12b-it-qat-q4_0.gguf",
        "thinking": True,
        "args": [],
    },
    "qwen3.5-9b": {
        "label": "Qwen 3.5 9B",
        "path": HERE / "models/qwen3.5-9b/Qwen3.5-9B-UD-Q4_K_XL.gguf",
        "thinking": True,
        # Qwen can think for thousands of tokens on simple questions; cap it
        "args": ["--reasoning-budget", "1024"],
    },
}
DEFAULT_MODEL = "gemma-4-12b"

# Flags for every model: all layers on the GPU, 16k-token context
CONTEXT_TOKENS = 16384
COMMON_ARGS = ["-ngl", "999", "-c", str(CONTEXT_TOKENS), "-fa", "on"]
LOAD_TIMEOUT = 180  # seconds to wait for a model to load

# Zoomed-out labels: what the label call is told, and below which zoom level
# boxes show only their label (both can be changed from the page's gear button)
DEFAULT_LABEL_PROMPT = ("You label one query in a branching conversation. Earlier queries are "
                        "given only as context. Write a 2-4 word label for what is specific to "
                        "the last query, not the broad topic the earlier queries already cover. "
                        "Reply with only the label.")
DEFAULT_LABEL_ZOOM = 0.35

# What a new tree's editable "System" box starts with, unless you've saved
# your own from the page's "Default prompt" button
DEFAULT_SYSTEM_PROMPT = "Keep every reply short: at most a few sentences."

# "Consolidate": rewrite a box's answer using what its follow-ups found out.
# Editable from the page's "Default Consolidation Prompt" button.
DEFAULT_CONSOLIDATE_PROMPT = (
    "Below is a question, the original answer to it, and later follow-up exchanges that "
    "continued the conversation. Write a new, complete answer to the original question only. "
    "Use the correct and useful information from the original answer and the follow-ups; where a "
    "later exchange corrects an earlier one, go with the correction. Drop wrong turns, tangents, "
    "and anything not needed to answer the question. Any earlier conversation shown is context "
    "only. Write it as a direct answer, not as a summary of a conversation, and don't mention the "
    "follow-ups. Match the original answer's format and style, but include everything needed for "
    "a full answer.")
# Tokens kept free for the model's thinking and its new answer. A consolidation
# whose input needs more than CONTEXT_TOKENS - this is refused.
CONSOLIDATE_RESERVE = 4096
