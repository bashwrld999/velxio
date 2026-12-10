"""Project catalog for the OSS collaboration feature.

The catalog is deliberately tiny: one SQLite table with the project name, its
creation time, and the initial Yjs snapshot. Live document updates are kept in
a separate ``ystore.db`` owned by ``pycrdt-store``.
"""

from __future__ import annotations

import os
import re
import sqlite3
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

_PROJECT_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_DATA_DIR: Path | None = None

DEFAULT_NAME = "Untitled project"
MAX_NAME_LENGTH = 80
SNAPSHOT_LIMIT = 20
SNAPSHOT_TOTAL_BYTES = 64 * 1024 * 1024


@dataclass(frozen=True)
class ProjectMeta:
    id: str
    name: str
    created_at: float
    initial_state: bytes | None


@dataclass(frozen=True)
class SnapshotMeta:
    id: int
    project_id: str
    created_at: float
    size: int


def default_data_dir() -> Path:
    """Where the catalog and ystore live when no explicit path is configured."""
    return Path(os.getenv("DATA_DIR", "data")) / "collab"


def configure_data_dir(path: Path | str) -> None:
    global _DATA_DIR
    _DATA_DIR = Path(path)


def data_dir() -> Path:
    path = _DATA_DIR or default_data_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path


def projects_db_path() -> Path:
    return data_dir() / "projects.db"


def ystore_db_path() -> Path:
    return data_dir() / "ystore.db"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(projects_db_path()), timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    data_dir()
    with _connect() as conn:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS projects ("
            "id TEXT PRIMARY KEY, "
            "name TEXT NOT NULL, "
            "created_at REAL NOT NULL, "
            "initial_state BLOB)"
        )
        conn.execute(
            "CREATE TABLE IF NOT EXISTS snapshots ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "project_id TEXT NOT NULL, "
            "created_at REAL NOT NULL, "
            "state BLOB NOT NULL)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_snapshots_project "
            "ON snapshots(project_id, created_at DESC, id DESC)"
        )
        conn.execute("PRAGMA user_version = 2")


def validate_project_id(project_id: str) -> bool:
    return bool(_PROJECT_ID_RE.fullmatch(project_id or ""))


def normalize_project_name(name: str) -> str:
    cleaned = re.sub(r"[\x00-\x1f\x7f]", "", name or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return DEFAULT_NAME
    return cleaned[:MAX_NAME_LENGTH]


def _row_to_meta(row: sqlite3.Row | None) -> ProjectMeta | None:
    if row is None:
        return None
    return ProjectMeta(
        id=row["id"],
        name=row["name"],
        created_at=float(row["created_at"]),
        initial_state=row["initial_state"],
    )


def list_project_meta() -> list[ProjectMeta]:
    with _connect() as conn:
        rows = conn.execute(
            "SELECT id, name, created_at, initial_state FROM projects ORDER BY created_at ASC"
        ).fetchall()
    return [meta for row in rows if (meta := _row_to_meta(row)) is not None]


def get_project_meta(project_id: str) -> ProjectMeta | None:
    if not validate_project_id(project_id):
        return None
    with _connect() as conn:
        row = conn.execute(
            "SELECT id, name, created_at, initial_state FROM projects WHERE id = ?",
            (project_id,),
        ).fetchone()
    return _row_to_meta(row)


def create_project_meta(name: str, initial_state: bytes) -> ProjectMeta:
    meta = ProjectMeta(
        id=uuid.uuid4().hex,
        name=normalize_project_name(name),
        created_at=time.time(),
        initial_state=initial_state,
    )
    with _connect() as conn:
        conn.execute(
            "INSERT INTO projects (id, name, created_at, initial_state) VALUES (?, ?, ?, ?)",
            (meta.id, meta.name, meta.created_at, meta.initial_state),
        )
    return meta


def rename_project_meta(project_id: str, name: str) -> ProjectMeta | None:
    if not validate_project_id(project_id):
        return None
    normalized = normalize_project_name(name)
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE projects SET name = ? WHERE id = ?",
            (normalized, project_id),
        )
        if cur.rowcount == 0:
            return None
    return get_project_meta(project_id)


def delete_project_meta(project_id: str) -> bool:
    if not validate_project_id(project_id):
        return False
    with _connect() as conn:
        cur = conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        conn.execute("DELETE FROM snapshots WHERE project_id = ?", (project_id,))
    return cur.rowcount > 0


def add_snapshot(
    project_id: str,
    state: bytes,
    *,
    created_at: float | None = None,
    limit: int = SNAPSHOT_LIMIT,
    max_bytes: int = SNAPSHOT_TOTAL_BYTES,
) -> SnapshotMeta:
    """Store a point-in-time copy and keep the newest ``limit`` snapshots.

    Also enforces a total-bytes budget so a long-lived project cannot fill the
    data volume; the newest snapshot is always kept, even above the budget.
    """
    timestamp = time.time() if created_at is None else created_at
    limit = max(1, limit)
    with _connect() as conn:
        cur = conn.execute(
            "INSERT INTO snapshots (project_id, created_at, state) VALUES (?, ?, ?)",
            (project_id, timestamp, state),
        )
        snapshot_id = int(cur.lastrowid)
        rows = conn.execute(
            "SELECT id, length(state) AS size FROM snapshots "
            "WHERE project_id = ? ORDER BY created_at DESC, id DESC",
            (project_id,),
        ).fetchall()
        keep: list[int] = []
        total = 0
        for row in rows:
            size = int(row["size"])
            if len(keep) >= limit or (keep and total + size > max_bytes):
                break
            keep.append(int(row["id"]))
            total += size
        if keep:
            placeholders = ",".join("?" for _ in keep)
            conn.execute(
                f"DELETE FROM snapshots WHERE project_id = ? "
                f"AND id NOT IN ({placeholders})",
                (project_id, *keep),
            )
        else:  # pragma: no cover - limit is always >= 1
            conn.execute("DELETE FROM snapshots WHERE project_id = ?", (project_id,))
    return SnapshotMeta(
        id=snapshot_id,
        project_id=project_id,
        created_at=timestamp,
        size=len(state),
    )


def list_snapshots(project_id: str) -> list[SnapshotMeta]:
    if not validate_project_id(project_id):
        return []
    with _connect() as conn:
        rows = conn.execute(
            "SELECT id, project_id, created_at, length(state) AS size "
            "FROM snapshots WHERE project_id = ? "
            "ORDER BY created_at DESC, id DESC",
            (project_id,),
        ).fetchall()
    return [
        SnapshotMeta(
            id=int(row["id"]),
            project_id=row["project_id"],
            created_at=float(row["created_at"]),
            size=int(row["size"]),
        )
        for row in rows
    ]


def get_snapshot(project_id: str, snapshot_id: int) -> bytes | None:
    if not validate_project_id(project_id):
        return None
    with _connect() as conn:
        row = conn.execute(
            "SELECT state FROM snapshots WHERE project_id = ? AND id = ?",
            (project_id, snapshot_id),
        ).fetchone()
    return bytes(row["state"]) if row is not None else None


def get_last_activity(project_id: str) -> float | None:
    """Newest Yjs update timestamp for a project, or None for an empty store."""
    if not validate_project_id(project_id):
        return None
    db = ystore_db_path()
    if not db.exists():
        return None
    try:
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
        try:
            row = conn.execute(
                "SELECT MAX(timestamp) FROM yupdates WHERE path = ?", (project_id,)
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return None
    if not row or row[0] is None:
        return None
    return float(row[0])


def delete_project_state(project_id: str) -> None:
    """Remove this project's persisted Yjs updates, tolerating a missing store."""
    if not validate_project_id(project_id):
        return
    db = ystore_db_path()
    if not db.exists():
        return
    try:
        conn = sqlite3.connect(str(db), timeout=5)
        try:
            with conn:
                conn.execute("DELETE FROM yupdates WHERE path = ?", (project_id,))
                conn.execute("DELETE FROM ycheckpoints WHERE path = ?", (project_id,))
        finally:
            conn.close()
    except sqlite3.Error:
        return
