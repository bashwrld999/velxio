"""Streaming proxy for OpenAI-compatible chat providers.

Two modes share one endpoint:

* the server-default provider configured with ``VELXIO_AI_*`` environment
  variables, and
* a per-browser provider supplied in the request (``provider``) so each person
  can bring their own model and key.

The proxy never stores or logs a provider key, forces the output-token cap for
both modes, and limits concurrency and request rate. Keys are held only for the
duration of one forwarded request.
"""

from __future__ import annotations

import ipaddress
import json
import re
import secrets
import time
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, ConfigDict

from app.ai.config import allow_http_from_env, current_limits, load_ai_config

router = APIRouter()

# Injected by tests; production uses the real client.
_client_factory = httpx.AsyncClient

# ip -> request timestamps within the last minute
_rate_buckets: dict[str, list[float]] = {}
_in_flight = 0

_LOCAL_HTTP_HOSTS = {"localhost", "127.0.0.1", "host.docker.internal"}
_ALLOWED_ROLES = {"system", "user", "assistant", "tool"}
_MAX_MESSAGES = 100
_MAX_INPUT_CHARS = 200_000
_MAX_TOOLS = 32


class CustomProvider(BaseModel):
    base_url: str
    model: str
    api_key: str = ""


class ChatRequest(BaseModel):
    # The panel may send a stale model/max_tokens; they are ignored, not
    # rejected, so an older client keeps working.
    model_config = ConfigDict(extra="allow")

    messages: list[dict[str, Any]]
    tools: list[dict[str, Any]] | None = None
    temperature: float | None = None
    # OpenCode Go requires a stable per-conversation id in this header. The
    # panel supplies one; the proxy generates one if an older client does not.
    session_id: str | None = None
    provider: CustomProvider | None = None


def _is_blocked_ip(host: str) -> bool:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return (
        address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_reserved
        or address.is_multicast
        or address.is_unspecified
    )


def _check_url(base_url: str, allow_http: bool) -> str:
    base = base_url.strip().rstrip("/")
    if not base or len(base) > 500:
        raise HTTPException(status_code=422, detail="Provider base URL is empty or too long.")
    parsed = urlsplit(base)
    if not parsed.netloc or not parsed.hostname:
        raise HTTPException(status_code=422, detail="Provider base URL is not a valid URL.")
    if parsed.scheme == "https":
        # Literal private/link-local addresses would turn this into an SSRF
        # gadget (cloud metadata, LAN services). DNS names are not resolved.
        if _is_blocked_ip(parsed.hostname):
            raise HTTPException(
                status_code=422,
                detail="Provider base URL must not point at a private or link-local address.",
            )
        return base
    if (
        parsed.scheme == "http"
        and allow_http
        and parsed.hostname.lower() in _LOCAL_HTTP_HOSTS
    ):
        return base
    raise HTTPException(
        status_code=422,
        detail=(
            "Provider base URL must use https. For a local Ollama set "
            "VELXIO_AI_ALLOW_HTTP=1 and use localhost, 127.0.0.1 or "
            "host.docker.internal."
        ),
    )


def _resolve(
    provider: CustomProvider | None,
) -> tuple[str, str, str, int, float, int, int]:
    """Return (base_url, api_key, model, max_tokens, timeout, concurrent, rpm)."""
    max_tokens, timeout, concurrent, rpm = current_limits()
    if provider is not None:
        base = _check_url(provider.base_url, allow_http_from_env())
        model = provider.model.strip()
        if not model or len(model) > 200:
            raise HTTPException(status_code=422, detail="Provider model is required.")
        if len(provider.api_key) > 500:
            raise HTTPException(status_code=422, detail="Provider API key is too long.")
        return base, provider.api_key.strip(), model, max_tokens, timeout, concurrent, rpm

    cfg = load_ai_config()
    if cfg is None:
        raise HTTPException(
            status_code=503,
            detail="No AI provider is configured. Set one in the AI panel or on the server.",
        )
    return (
        _check_url(cfg.base_url, cfg.allow_http),
        cfg.api_key,
        cfg.model,
        cfg.max_output_tokens,
        cfg.request_timeout_seconds,
        cfg.max_concurrent,
        cfg.requests_per_minute,
    )


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    # Caddy and nginx append the real peer, so the last entry is the one the
    # nearest proxy saw. Earlier entries can be client-supplied.
    entries = [entry.strip() for entry in forwarded.split(",") if entry.strip()]
    if entries:
        return entries[-1]
    return request.client.host if request.client else "unknown"


def _check_rate(ip: str, per_minute: int) -> None:
    now = time.monotonic()
    recent = [t for t in _rate_buckets.get(ip, ()) if now - t < 60.0]
    if len(recent) >= per_minute:
        _rate_buckets[ip] = recent
        raise HTTPException(status_code=429, detail="Too many AI requests. Try again in a minute.")
    recent.append(now)
    _rate_buckets[ip] = recent


def _is_opencode_host(base_url: str) -> bool:
    host = (urlsplit(base_url).hostname or "").lower()
    return host == "opencode.ai" or host.endswith(".opencode.ai")


def _validate(body: ChatRequest) -> None:
    if not 1 <= len(body.messages) <= _MAX_MESSAGES:
        raise HTTPException(status_code=422, detail="Send between 1 and 100 messages.")
    for message in body.messages:
        if message.get("role") not in _ALLOWED_ROLES:
            raise HTTPException(status_code=422, detail="Unsupported message role.")
    if len(json.dumps(body.messages, ensure_ascii=False)) > _MAX_INPUT_CHARS:
        raise HTTPException(status_code=413, detail="The AI request is too large.")
    if body.tools is not None and len(body.tools) > _MAX_TOOLS:
        raise HTTPException(status_code=422, detail="Too many tools.")
    if body.session_id is not None:
        session = body.session_id.strip()
        if not session or len(session) > 100 or not re.fullmatch(r"[A-Za-z0-9._:-]+", session):
            raise HTTPException(status_code=422, detail="Invalid session id.")


@router.get("/status")
async def ai_status() -> dict[str, Any]:
    cfg = load_ai_config()
    return {
        "enabled": cfg is not None,
        "model": cfg.model if cfg is not None else None,
        "customAllowed": True,
    }


@router.post("/chat")
async def ai_chat(request: Request, body: ChatRequest) -> Response:
    global _in_flight

    _validate(body)
    base_url, api_key, model, max_tokens, timeout, concurrent, rpm = _resolve(body.provider)

    _check_rate(_client_ip(request), rpm)

    if _in_flight >= concurrent:
        raise HTTPException(status_code=429, detail="The AI is busy. Try again in a moment.")

    payload: dict[str, Any] = {
        "model": model,
        "messages": body.messages,
        "stream": True,
        "max_tokens": max_tokens,
    }
    if body.tools:
        payload["tools"] = body.tools
    if body.temperature is not None:
        payload["temperature"] = max(0.0, min(2.0, body.temperature))

    headers = {
        "Content-Type": "application/json",
        # OpenCode Go asks clients to identify themselves instead of using a
        # generic SDK/HTTP-library user agent.
        "User-Agent": "velxio-ai-panel/1.0",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if _is_opencode_host(base_url):
        # Stable per-conversation id for routing and prompt-cache affinity.
        headers["x-opencode-session"] = (
            (body.session_id or "").strip() or secrets.token_hex(16)
        )

    client = _client_factory(
        timeout=httpx.Timeout(connect=15.0, read=timeout, write=60.0, pool=15.0)
    )
    _in_flight += 1
    try:
        upstream_request = client.build_request(
            "POST", f"{base_url}/chat/completions", json=payload, headers=headers
        )
        upstream = await client.send(upstream_request, stream=True)
    except HTTPException:
        _in_flight = max(0, _in_flight - 1)
        await client.aclose()
        raise
    except Exception as exc:  # pragma: no cover - network failure path
        _in_flight = max(0, _in_flight - 1)
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"The AI provider could not be reached: {exc}")

    if upstream.status_code >= 400:
        data = (await upstream.aread())[:65_536]
        media_type = upstream.headers.get("content-type", "application/json")
        await upstream.aclose()
        await client.aclose()
        _in_flight = max(0, _in_flight - 1)
        return Response(content=data, status_code=upstream.status_code, media_type=media_type)

    async def relay():
        global _in_flight
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            try:
                await upstream.aclose()
            finally:
                await client.aclose()
                _in_flight = max(0, _in_flight - 1)

    return StreamingResponse(
        relay(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
