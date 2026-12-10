"""Browser origins allowed to open a collaboration WebSocket.

The REST API is protected by the existing CORS middleware. WebSockets do not
go through that middleware, so the room gate repeats the same allowlist and
also accepts a same-origin request (self-hosting by IP or arbitrary hostname).
"""

from __future__ import annotations

from app.core.config import settings


def allowed_origins() -> list[str]:
    origins = {
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:5175",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        settings.FRONTEND_URL,
    }
    return [origin.rstrip("/") for origin in origins if origin]
