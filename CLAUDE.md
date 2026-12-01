# Rules for this project

- Browser testing (Ajay's rule, 2026-11-28, to save tokens): small changes are not browser-tested; Ajay tests them himself. For bigger changes you may decide to test, but say so up front and keep it lean. Always test when Ajay explicitly asks. In every report, say plainly whether you tested.
- Ajay may have the app running on port 8000 with real spaces. Never stop it or touch `spaces/` or `settings.json`. When testing, use a separate copy: `cd backend && PORT=8001 LLAMA_PORT=8091 PRELOAD=0 SPACES_DIR=<scratch folder> SETTINGS_FILE=<scratch file> uv run server.py`, then open http://127.0.0.1:8001/ in the built-in browser. If no copy is running, `backend/run.sh` is fine too.
- Python: always use uv (`uv add`, `uv run`), never pip.
- The frontend is plain scripts sharing one global scope (no build step); keep the load order in `frontend/index.html`.
