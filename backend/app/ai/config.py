"""AI provider settings read straight from the environment.

Kept out of ``app.core.config`` on purpose: the pro overlay replaces that
module wholesale and does not define these fields. Reading the variables here
keeps the OSS AI proxy working in both trees.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

_TRUE = {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class AIConfig:
    base_url: str
    api_key: str
    model: str
    max_output_tokens: int
    request_timeout_seconds: float
    max_concurrent: int
    requests_per_minute: int
    allow_http: bool


def _int(name: str, default: int, lo: int, hi: int) -> int:
    try:
        value = int(os.getenv(name, "").strip() or default)
    except ValueError:
        return default
    return max(lo, min(hi, value))


def _float(name: str, default: float, lo: float, hi: float) -> float:
    try:
        value = float(os.getenv(name, "").strip() or default)
    except ValueError:
        return default
    return max(lo, min(hi, value))


def allow_http_from_env() -> bool:
    return os.getenv("VELXIO_AI_ALLOW_HTTP", "").strip().lower() in _TRUE


def model_allowlist() -> list[str]:
    """Optional server-side allowlist for the models a person may choose.

    Empty means the provider's own list decides; the configured default model
    is always allowed, even when it is not listed here.
    """
    raw = os.getenv("VELXIO_AI_MODELS", "")
    return [item.strip() for item in raw.split(",") if item.strip()]


def load_ai_config() -> AIConfig | None:
    """The optional server-default provider.

    ``None`` means the host did not configure one. A person can still use the
    panel with their own provider; only the "Use this server's AI" choice is
    unavailable.
    """
    base_url = os.getenv("VELXIO_AI_BASE_URL", "").strip().rstrip("/")
    model = os.getenv("VELXIO_AI_MODEL", "").strip()
    if not base_url or not model:
        return None
    return AIConfig(
        base_url=base_url,
        api_key=os.getenv("VELXIO_AI_API_KEY", "").strip(),
        model=model,
        max_output_tokens=_int("VELXIO_AI_MAX_OUTPUT_TOKENS", 2048, 128, 32_768),
        request_timeout_seconds=_float("VELXIO_AI_REQUEST_TIMEOUT_SECONDS", 300.0, 5.0, 900.0),
        max_concurrent=_int("VELXIO_AI_MAX_CONCURRENT", 3, 1, 32),
        requests_per_minute=_int("VELXIO_AI_REQUESTS_PER_MINUTE", 20, 1, 600),
        allow_http=allow_http_from_env(),
    )


def current_limits() -> tuple[int, float, int, int]:
    """(max_output_tokens, timeout, max_concurrent, requests_per_minute).

    Falls back to the same defaults when no server provider is configured, so
    a custom-provider request is capped identically.
    """
    return (
        _int("VELXIO_AI_MAX_OUTPUT_TOKENS", 2048, 128, 32_768),
        _float("VELXIO_AI_REQUEST_TIMEOUT_SECONDS", 300.0, 5.0, 900.0),
        _int("VELXIO_AI_MAX_CONCURRENT", 3, 1, 32),
        _int("VELXIO_AI_REQUESTS_PER_MINUTE", 20, 1, 600),
    )
