"""REST API for the shared project catalog."""

from __future__ import annotations

import base64
import binascii

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel
from pycrdt import Doc
from starlette.concurrency import run_in_threadpool

from app.collab import metadata
from app.collab.runtime import get_collab_runtime
from app.core.config import settings

router = APIRouter()


class ProjectSummary(BaseModel):
    id: str
    name: str
    created_at: float
    last_activity: float
    online: int


class CreateProjectRequest(BaseModel):
    name: str
    initial_state: str


class RenameProjectRequest(BaseModel):
    name: str


class SnapshotSummary(BaseModel):
    id: int
    created_at: float
    size: int


def _runtime_or_503():
    runtime = get_collab_runtime()
    if runtime is None or not runtime.enabled:
        raise HTTPException(status_code=503, detail="Collaboration is disabled on this server.")
    return runtime


def _summary(meta: metadata.ProjectMeta, runtime) -> ProjectSummary:
    last = metadata.get_last_activity(meta.id)
    return ProjectSummary(
        id=meta.id,
        name=meta.name,
        created_at=meta.created_at,
        last_activity=last if last is not None else meta.created_at,
        online=runtime.online_count(meta.id),
    )


@router.get("/status")
async def collab_status():
    runtime = get_collab_runtime()
    return {
        "enabled": bool(runtime and runtime.enabled),
        "max_initial_state_bytes": (
            runtime.max_initial_state_bytes
            if runtime is not None
            else getattr(settings, "COLLAB_MAX_INITIAL_STATE_BYTES", 32 * 1024 * 1024)
        ),
    }


@router.get("/projects", response_model=list[ProjectSummary])
async def list_projects():
    runtime = _runtime_or_503()
    metas = await run_in_threadpool(metadata.list_project_meta)
    summaries = [_summary(meta, runtime) for meta in metas]
    summaries.sort(key=lambda item: item.last_activity, reverse=True)
    return summaries


@router.post("/projects", response_model=ProjectSummary, status_code=201)
async def create_project(request: CreateProjectRequest):
    runtime = _runtime_or_503()
    try:
        raw = base64.b64decode(request.initial_state, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=400, detail="Invalid initial Yjs state.")
    if len(raw) > runtime.max_initial_state_bytes:
        raise HTTPException(status_code=400, detail="Initial project state is too large.")
    try:
        Doc().apply_update(raw)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid initial Yjs state.")
    meta = await run_in_threadpool(metadata.create_project_meta, request.name, raw)
    return _summary(meta, runtime)


@router.get("/projects/{project_id}", response_model=ProjectSummary)
async def get_project(project_id: str):
    runtime = _runtime_or_503()
    meta = await run_in_threadpool(metadata.get_project_meta, project_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    return _summary(meta, runtime)


@router.post(
    "/projects/{project_id}/duplicate",
    response_model=ProjectSummary,
    status_code=201,
)
async def duplicate_project(project_id: str):
    runtime = _runtime_or_503()
    meta = await run_in_threadpool(metadata.get_project_meta, project_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    state = await runtime.snapshot_state(project_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Project state not found.")
    if len(state) > runtime.max_initial_state_bytes:
        raise HTTPException(status_code=400, detail="Project state is too large.")
    copy = await run_in_threadpool(
        metadata.create_project_meta, f"{meta.name} (copy)", state
    )
    return _summary(copy, runtime)


@router.get(
    "/projects/{project_id}/snapshots",
    response_model=list[SnapshotSummary],
)
async def list_project_snapshots(project_id: str):
    _runtime_or_503()
    meta = await run_in_threadpool(metadata.get_project_meta, project_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    rows = await run_in_threadpool(metadata.list_snapshots, project_id)
    return [
        SnapshotSummary(id=row.id, created_at=row.created_at, size=row.size)
        for row in rows
    ]


@router.post(
    "/projects/{project_id}/snapshots",
    response_model=SnapshotSummary,
    status_code=201,
)
async def create_project_snapshot(project_id: str):
    runtime = _runtime_or_503()
    meta = await run_in_threadpool(metadata.get_project_meta, project_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    state = await runtime.snapshot_state(project_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Project state not found.")
    snapshot = await run_in_threadpool(metadata.add_snapshot, project_id, state)
    return SnapshotSummary(
        id=snapshot.id, created_at=snapshot.created_at, size=snapshot.size
    )


@router.post(
    "/projects/{project_id}/snapshots/{snapshot_id}/restore",
    status_code=204,
)
async def restore_project_snapshot(project_id: str, snapshot_id: int):
    runtime = _runtime_or_503()
    meta = await run_in_threadpool(metadata.get_project_meta, project_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    state = await run_in_threadpool(metadata.get_snapshot, project_id, snapshot_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Snapshot not found.")
    await runtime.restore_snapshot(project_id, state)
    return Response(status_code=204)


@router.patch("/projects/{project_id}", response_model=ProjectSummary)
async def rename_project(project_id: str, request: RenameProjectRequest):
    runtime = _runtime_or_503()
    meta = await run_in_threadpool(metadata.rename_project_meta, project_id, request.name)
    if meta is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    await runtime.rename_live(project_id, meta.name)
    return _summary(meta, runtime)


@router.delete("/projects/{project_id}", status_code=204)
async def delete_project(project_id: str):
    runtime = _runtime_or_503()
    meta = await run_in_threadpool(metadata.get_project_meta, project_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    # Drop the catalog entry first so an automatic reconnect cannot recreate
    # the room between closing the sockets and deleting the state.
    await run_in_threadpool(metadata.delete_project_meta, project_id)
    await runtime.close_room(project_id)
    await run_in_threadpool(metadata.delete_project_state, project_id)
    return Response(status_code=204)
