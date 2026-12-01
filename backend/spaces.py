"""Spaces: saved canvases, one folder each.

spaces/<name>-<id>/space.json = {"name", "created", "updated", "canvas"}
The canvas is whatever the page sends; this file only stores it."""

import json
import os
import re
import secrets
import shutil
import time
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from send2trash import send2trash

from config import SPACES_DIR

router = APIRouter(prefix="/api/spaces")

SPACE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,80}$")  # also blocks paths like ../


def not_found():
    return JSONResponse({"error": "No such space"}, status_code=404)


def space_file(space_id: str) -> Path | None:
    if not SPACE_ID.match(space_id):
        return None
    return SPACES_DIR / space_id / "space.json"


def read_space(space_id: str) -> dict | None:
    path = space_file(space_id)
    if path is None or not path.exists():
        return None
    return json.loads(path.read_text())


def write_space(space_id: str, space: dict):
    """Write to a temp file, then swap it in, so a crash or power cut can
    never leave a half-written space."""
    path = space_file(space_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(space, ensure_ascii=False, indent=1))
    os.replace(tmp, path)


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "space"


def now_ms() -> int:
    return int(time.time() * 1000)


@router.get("")
def list_spaces():
    spaces = []
    if SPACES_DIR.exists():
        for d in SPACES_DIR.iterdir():
            try:
                sp = read_space(d.name) if d.is_dir() else None
            except (OSError, ValueError):
                sp = None
            if sp:
                spaces.append({"id": d.name, "name": sp.get("name", d.name),
                               "updated": sp.get("updated", 0)})
    spaces.sort(key=lambda s: s["updated"], reverse=True)
    return {"spaces": spaces}


class NewSpace(BaseModel):
    name: str = "Untitled space"


@router.post("")
def create_space(body: NewSpace):
    name = body.name.strip() or "Untitled space"
    space_id = f"{slugify(name)}-{secrets.token_hex(3)}"
    t = now_ms()
    write_space(space_id, {"name": name, "created": t, "updated": t, "canvas": None})
    return {"id": space_id, "name": name, "updated": t}


@router.get("/{space_id}")
def get_space(space_id: str):
    sp = read_space(space_id)
    return {"id": space_id, **sp} if sp else not_found()


class SpaceUpdate(BaseModel):
    name: str | None = None
    canvas: dict | None = None


@router.put("/{space_id}")
# The page also uses POST …/save when it closes (browsers only allow POST there)
@router.post("/{space_id}/save")
def update_space(space_id: str, body: SpaceUpdate):
    sp = read_space(space_id)
    if sp is None:
        return not_found()
    changed = False
    name = (body.name or "").strip()
    if name and name != sp.get("name"):
        sp["name"] = name
        changed = True
        # Rename the folder too, so the spaces folder is easy to browse
        # (the random ending keeps it unique)
        new_id = f"{slugify(name)}-{space_id.rsplit('-', 1)[-1]}"
        if new_id != space_id and not (SPACES_DIR / new_id).exists():
            os.rename(SPACES_DIR / space_id, SPACES_DIR / new_id)
            space_id = new_id
    if body.canvas is not None and body.canvas != sp.get("canvas"):
        sp["canvas"] = body.canvas
        changed = True
    if changed:  # nothing new: don't touch the disk at all
        sp["updated"] = now_ms()
        write_space(space_id, sp)
    return {"id": space_id, "name": sp["name"], "updated": sp["updated"], "written": changed}


@router.delete("/{space_id}")
def delete_space(space_id: str):
    """Move the space's folder to the macOS Trash (recoverable there).
    If that fails, move it to spaces/.trash instead."""
    path = space_file(space_id)
    if path is None or not path.parent.exists():
        return not_found()
    try:
        send2trash(str(path.parent))
        where = "Trash"
    except Exception:
        backup = SPACES_DIR / ".trash" / f"{space_id}-{now_ms()}"
        backup.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(path.parent), str(backup))
        where = str(backup)
    return {"deleted": space_id, "moved_to": where}
