"""The seam between the REST catalog and the live room server."""

from __future__ import annotations

from typing import Protocol

from app.core.config import settings


class CollaborationRuntime(Protocol):
    enabled: bool
    max_initial_state_bytes: int

    def online_count(self, project_id: str) -> int: ...

    async def close_room(self, project_id: str) -> None: ...

    async def rename_live(self, project_id: str, name: str) -> None: ...

    async def snapshot_state(self, project_id: str) -> bytes | None: ...

    async def restore_snapshot(self, project_id: str, state: bytes) -> None: ...


class NullCollabRuntime:
    """No room server (disabled, pro overlay, or missing dependencies)."""

    def __init__(self, enabled: bool = False, max_initial_state_bytes: int | None = None):
        self.enabled = enabled
        self.max_initial_state_bytes = (
            getattr(settings, "COLLAB_MAX_INITIAL_STATE_BYTES", 32 * 1024 * 1024)
            if max_initial_state_bytes is None
            else max_initial_state_bytes
        )

    def online_count(self, project_id: str) -> int:
        return 0

    async def close_room(self, project_id: str) -> None:
        return None

    async def rename_live(self, project_id: str, name: str) -> None:
        return None

    async def snapshot_state(self, project_id: str) -> bytes | None:
        return None

    async def restore_snapshot(self, project_id: str, state: bytes) -> None:
        return None


_runtime: CollaborationRuntime | None = None


def set_collab_runtime(runtime: CollaborationRuntime | None) -> None:
    global _runtime
    _runtime = runtime


def get_collab_runtime() -> CollaborationRuntime | None:
    return _runtime
