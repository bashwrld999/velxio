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

import hashlib
import ipaddress
import json
import math
import re
import secrets
import time
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, ConfigDict

from app.ai.config import (
    allow_http_from_env,
    current_limits,
    load_ai_config,
    model_allowlist,
)

router = APIRouter()

# Injected by tests; production uses the real client.
_client_factory = httpx.AsyncClient

# ip -> request timestamps within the last minute
_rate_buckets: dict[str, list[float]] = {}
_in_flight = 0

# (base_url, hashed key) -> (expires_at, models, error message)
_models_cache: dict[
    tuple[str, str], tuple[float, list[dict[str, Any]] | None, str | None]
] = {}
_MODELS_TTL = 300.0
_MODELS_ERROR_TTL = 30.0
_MODELS_CACHE_LIMIT = 32
_MAX_MODELS = 500

_LOCAL_HTTP_HOSTS = {"localhost", "127.0.0.1", "host.docker.internal"}
_ALLOWED_ROLES = {"system", "user", "assistant", "tool"}
_MAX_MESSAGES = 100
_MAX_INPUT_CHARS = 200_000
_MAX_TOOLS = 32


class CustomProvider(BaseModel):
    base_url: str
    # Listing a provider's models does not need a model id; chat validates it.
    model: str = ""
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
    # Server mode only: the model chosen in the picker. Ignored for a custom
    # provider, which carries its own model in `provider.model`.
    model: str | None = None


class ModelsRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    provider: CustomProvider | None = None
    refresh: bool = False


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


def _target(provider: CustomProvider | None) -> tuple[str, str]:
    """Return (base_url, api_key) for a custom or the server provider."""
    if provider is not None:
        base = _check_url(provider.base_url, allow_http_from_env())
        if len(provider.api_key) > 500:
            raise HTTPException(status_code=422, detail="Provider API key is too long.")
        return base, provider.api_key.strip()

    cfg = load_ai_config()
    if cfg is None:
        raise HTTPException(
            status_code=503,
            detail="No AI provider is configured. Set one in the AI panel or on the server.",
        )
    return _check_url(cfg.base_url, cfg.allow_http), cfg.api_key


def _resolve(
    provider: CustomProvider | None,
) -> tuple[str, str, str, int, float, int, int]:
    """Return (base_url, api_key, model, max_tokens, timeout, concurrent, rpm)."""
    max_tokens, timeout, concurrent, rpm = current_limits()
    base, api_key = _target(provider)
    if provider is not None:
        model = provider.model.strip()
        if not model or len(model) > 200:
            raise HTTPException(status_code=422, detail="Provider model is required.")
        return base, api_key, model, max_tokens, timeout, concurrent, rpm

    cfg = load_ai_config()
    assert cfg is not None  # _target already rejected the no-config case
    return (
        base,
        api_key,
        cfg.model,
        cfg.max_output_tokens,
        cfg.request_timeout_seconds,
        cfg.max_concurrent,
        cfg.requests_per_minute,
    )


def _provider_headers(
    base_url: str, api_key: str, session_id: str | None = None
) -> dict[str, str]:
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
            (session_id or "").strip() or secrets.token_hex(16)
        )
    return headers


def _cache_key(base_url: str, api_key: str) -> tuple[str, str]:
    return base_url, hashlib.sha256(api_key.encode()).hexdigest()[:16]


def _cache_set(
    key: tuple[str, str],
    value: tuple[float, list[dict[str, Any]] | None, str | None],
) -> None:
    now = time.monotonic()
    for stale in [item for item, entry in _models_cache.items() if entry[0] <= now]:
        _models_cache.pop(stale, None)
    _models_cache[key] = value
    while len(_models_cache) > _MODELS_CACHE_LIMIT:
        oldest = min(_models_cache, key=lambda item: _models_cache[item][0])
        _models_cache.pop(oldest, None)


_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$")


def _cached_model_ids(base_url: str, api_key: str) -> set[str] | None:
    """Model ids from a live cache entry; None when there is nothing usable.

    Chat never fetches to validate a model, so a cold cache means the id is
    checked by pattern and the provider has the final word.
    """
    entry = _models_cache.get(_cache_key(base_url, api_key))
    if entry is None or entry[2] is not None or entry[0] <= time.monotonic():
        return None
    return {model["id"] for model in entry[1] or []}


def _choose_model(
    requested: str | None, default: str, base_url: str, api_key: str
) -> str:
    if requested is None or not requested.strip():
        return default
    requested = requested.strip()
    if requested == default:
        return default

    allow = model_allowlist()
    if allow:
        if requested not in allow:
            raise HTTPException(
                status_code=422, detail="That model is not allowed on this server."
            )
        return requested

    cached = _cached_model_ids(base_url, api_key)
    if cached is not None:
        if requested not in cached:
            raise HTTPException(
                status_code=422,
                detail="That model is not available for this provider.",
            )
        return requested

    # No live list to check against: keep the id conservative, but a provider's
    # own catalogue (e.g. Vertex's `model@version`) is accepted once listed.
    if not _MODEL_ID_RE.fullmatch(requested):
        raise HTTPException(status_code=422, detail="That model id is not valid.")
    return requested


def _number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(float(value)) else None
    if isinstance(value, str):
        try:
            parsed = float(value)
        except ValueError:
            return None
        return parsed if math.isfinite(parsed) else None
    return None


def _price(row: dict[str, Any], kind: str) -> float | None:
    cost = row.get("cost")
    if isinstance(cost, dict):
        text = cost.get("text")
        if isinstance(text, dict):
            part = text.get(kind)
            if isinstance(part, dict):
                price = _number(part.get("price"))
                if price is not None:
                    return round(price, 6)

    pricing = row.get("pricing")
    if isinstance(pricing, dict):
        per_token = _number(
            pricing.get("prompt" if kind == "input" else "completion")
        )
        if per_token is not None:
            return round(per_token * 1_000_000, 6)
    return None


def normalize_models(payload: object) -> list[dict[str, Any]]:
    """Reduce an OpenAI-shaped model list to the fields the picker uses."""
    rows: object
    if isinstance(payload, dict):
        rows = payload.get("data")
    else:
        rows = payload
    if not isinstance(rows, list):
        return []

    models: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        model_id = row.get("id")
        if not isinstance(model_id, str):
            continue
        model_id = model_id.strip()
        if not model_id or len(model_id) > 200 or model_id in seen:
            continue
        kind = row.get("type")
        if isinstance(kind, str) and kind and kind != "chat":
            continue
        seen.add(model_id)

        limit = row.get("limit")
        limit = limit if isinstance(limit, dict) else {}
        context = (
            _number(limit.get("context"))
            or _number(row.get("context_length"))
            or _number(row.get("context_window"))
        )
        max_output = (
            _number(limit.get("output")) or _number(row.get("max_output_tokens"))
        )

        capabilities = row.get("capabilities")
        capabilities = capabilities if isinstance(capabilities, dict) else {}
        tools = capabilities.get("tools")
        tools = tools.get("supported") if isinstance(tools, dict) else None
        if not isinstance(tools, bool):
            tools = row.get("supports_tools")
            tools = tools if isinstance(tools, bool) else None
        reasoning = capabilities.get("reasoning")
        reasoning = (
            reasoning.get("supported") if isinstance(reasoning, dict) else None
        )
        reasoning = reasoning if isinstance(reasoning, bool) else None

        name = row.get("name")
        models.append(
            {
                "id": model_id,
                "name": name.strip() if isinstance(name, str) and name.strip() else model_id,
                "context": int(context) if context is not None else None,
                "max_output": int(max_output) if max_output is not None else None,
                "tools": tools,
                "reasoning": reasoning,
                "input_price": _price(row, "input"),
                "output_price": _price(row, "output"),
            }
        )
        if len(models) >= _MAX_MODELS:
            break
    return models


async def _fetch_models(
    base_url: str, api_key: str, refresh: bool
) -> list[dict[str, Any]]:
    key = _cache_key(base_url, api_key)
    now = time.monotonic()
    cached = _models_cache.get(key)
    if cached is not None and not refresh and cached[0] > now:
        if cached[2] is not None:
            raise HTTPException(status_code=502, detail=cached[2])
        return cached[1] or []

    client = _client_factory(
        timeout=httpx.Timeout(connect=15.0, read=20.0, write=20.0, pool=15.0)
    )
    try:
        response = await client.get(
            f"{base_url}/models", headers=_provider_headers(base_url, api_key)
        )
        if response.status_code >= 400:
            message = (
                f"The provider returned {response.status_code}: "
                f"{response.text[:500]}"
            )
            _cache_set(key, (now + _MODELS_ERROR_TTL, None, message))
            raise HTTPException(status_code=502, detail=message)
        models = normalize_models(response.json())
    except HTTPException:
        raise
    except Exception as exc:  # pragma: no cover - network failure path
        message = f"The AI provider could not be reached: {exc}"
        _cache_set(key, (now + _MODELS_ERROR_TTL, None, message))
        raise HTTPException(status_code=502, detail=message)
    finally:
        await client.aclose()

    _cache_set(key, (now + _MODELS_TTL, models, None))
    return models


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
        "defaultModel": cfg.model if cfg is not None else None,
        "customAllowed": True,
    }


@router.post("/models")
async def ai_models(request: Request, body: ModelsRequest) -> dict[str, Any]:
    base_url, api_key = _target(body.provider)
    _check_rate(_client_ip(request), current_limits()[3])

    # The allowlist is the host's server-provider budget; a custom provider is
    # the caller's own key and lists whatever it can use.
    allow = model_allowlist() if body.provider is None else []
    try:
        models = await _fetch_models(base_url, api_key, body.refresh)
    except HTTPException:
        if not allow:
            raise
        # A known allowlist is still useful when the provider cannot answer;
        # the rows simply carry no metadata.
        models = [
            {
                "id": model_id,
                "name": model_id,
                "context": None,
                "max_output": None,
                "tools": None,
                "reasoning": None,
                "input_price": None,
                "output_price": None,
            }
            for model_id in allow
        ]

    if allow:
        by_id = {model["id"]: model for model in models}
        models = [by_id[model_id] for model_id in allow if model_id in by_id]

    return {
        "source": "custom" if body.provider is not None else "server",
        "base_url": base_url,
        "restricted": bool(allow),
        "fetched_at": int(time.time()),
        "models": models,
    }


async def _send_streaming(
    client: httpx.AsyncClient,
    url: str,
    payload: dict[str, Any],
    headers: dict[str, str],
) -> tuple[httpx.Response, bytes | None]:
    """Send the streaming request, retrying once without stream_options.

    Some OpenAI-compatible providers reject stream_options with a 400. The
    retry keeps those providers working; the returned body is the already-read
    error for the caller when no retry applied.
    """
    request = client.build_request("POST", url, json=payload, headers=headers)
    upstream = await client.send(request, stream=True)
    if upstream.status_code not in (400, 422):
        return upstream, None

    body = (await upstream.aread())[:65_536]
    lowered = body.lower()
    if b"stream_options" not in lowered and b"include_usage" not in lowered:
        return upstream, body

    await upstream.aclose()
    retry_payload = {key: value for key, value in payload.items() if key != "stream_options"}
    request = client.build_request("POST", url, json=retry_payload, headers=headers)
    upstream = await client.send(request, stream=True)
    return upstream, None


@router.post("/chat")
async def ai_chat(request: Request, body: ChatRequest) -> Response:
    global _in_flight

    _validate(body)
    base_url, api_key, default_model, max_tokens, timeout, concurrent, rpm = _resolve(
        body.provider
    )
    model = default_model if body.provider is not None else _choose_model(
        body.model, default_model, base_url, api_key
    )

    _check_rate(_client_ip(request), rpm)

    if _in_flight >= concurrent:
        raise HTTPException(status_code=429, detail="The AI is busy. Try again in a moment.")

    payload: dict[str, Any] = {
        "model": model,
        "messages": body.messages,
        "stream": True,
        "max_tokens": max_tokens,
        "stream_options": {"include_usage": True},
    }
    if body.tools:
        payload["tools"] = body.tools
    if body.temperature is not None:
        payload["temperature"] = max(0.0, min(2.0, body.temperature))

    headers = _provider_headers(base_url, api_key, body.session_id)

    client = _client_factory(
        timeout=httpx.Timeout(connect=15.0, read=timeout, write=60.0, pool=15.0)
    )
    _in_flight += 1
    try:
        upstream, preloaded = await _send_streaming(
            client, f"{base_url}/chat/completions", payload, headers
        )
    except HTTPException:
        _in_flight = max(0, _in_flight - 1)
        await client.aclose()
        raise
    except Exception as exc:  # pragma: no cover - network failure path
        _in_flight = max(0, _in_flight - 1)
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"The AI provider could not be reached: {exc}")

    if upstream.status_code >= 400:
        data = preloaded if preloaded is not None else (await upstream.aread())[:65_536]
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
