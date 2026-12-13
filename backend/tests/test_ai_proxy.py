import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.ai import routes as ai_routes
from fastapi import HTTPException


def make_app():
    app = FastAPI()
    app.include_router(ai_routes.router, prefix="/api/ai")
    return app


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for name in (
        "VELXIO_AI_BASE_URL",
        "VELXIO_AI_API_KEY",
        "VELXIO_AI_MODEL",
        "VELXIO_AI_MAX_OUTPUT_TOKENS",
        "VELXIO_AI_MAX_CONCURRENT",
        "VELXIO_AI_REQUESTS_PER_MINUTE",
        "VELXIO_AI_ALLOW_HTTP",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(ai_routes, "_rate_buckets", {})
    monkeypatch.setattr(ai_routes, "_in_flight", 0)


def install_mock(monkeypatch, handler):
    real_factory = httpx.AsyncClient

    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_factory(*args, **kwargs)

    monkeypatch.setattr(ai_routes, "_client_factory", factory)


def test_status_disabled_without_config():
    client = TestClient(make_app())
    assert client.get("/api/ai/status").json() == {
        "enabled": False,
        "model": None,
        "defaultModel": None,
        "customAllowed": True,
    }


def test_chat_requires_some_provider():
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat", json={"messages": [{"role": "user", "content": "hi"}]}
    )
    assert response.status_code == 503


def test_server_default_forces_model_and_key(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_API_KEY", "secret-key")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            stream=httpx.ByteStream(b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'),
        )

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    assert client.get("/api/ai/status").json() == {
        "enabled": True,
        "model": "test/model",
        "defaultModel": "test/model",
        "customAllowed": True,
    }
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "max_tokens": 999999,
        },
    )
    assert response.status_code == 200
    assert seen["url"] == "https://provider.test/v1/chat/completions"
    assert seen["auth"] == "Bearer secret-key"
    assert seen["body"]["model"] == "test/model"
    assert seen["body"]["stream"] is True
    assert seen["body"]["max_tokens"] == 2048


def test_server_default_http_requires_flag(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "http://host.docker.internal:11434/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "qwen")
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat", json={"messages": [{"role": "user", "content": "hi"}]}
    )
    assert response.status_code == 422


def test_custom_provider_forwards_its_own_values(monkeypatch):
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "provider": {
                "base_url": "https://mine.test/v1",
                "model": "my/model",
                "api_key": "my-key",
            },
        },
    )
    assert response.status_code == 200
    assert seen["url"] == "https://mine.test/v1/chat/completions"
    assert seen["auth"] == "Bearer my-key"
    assert seen["body"]["model"] == "my/model"


def test_custom_http_provider_blocked_by_default():
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "provider": {"base_url": "http://localhost:11434/v1", "model": "qwen"},
        },
    )
    assert response.status_code == 422


def test_custom_https_private_ip_blocked():
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "provider": {"base_url": "https://169.254.169.254/v1", "model": "x"},
        },
    )
    assert response.status_code == 422


def test_custom_http_provider_allowed_for_local_hosts(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_ALLOW_HTTP", "1")
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "provider": {
                "base_url": "http://host.docker.internal:11434/v1",
                "model": "qwen",
            },
        },
    )
    assert response.status_code == 200
    assert seen["url"] == "http://host.docker.internal:11434/v1/chat/completions"


def test_custom_http_provider_rejects_other_hosts(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_ALLOW_HTTP", "1")
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "provider": {"base_url": "http://169.254.169.254/v1", "model": "x"},
        },
    )
    assert response.status_code == 422


def test_opencode_provider_gets_session_and_user_agent(monkeypatch):
    seen = {}

    def handler(request):
        seen["session"] = request.headers.get("x-opencode-session")
        seen["ua"] = request.headers.get("user-agent")
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "session_id": "conv-123",
            "provider": {
                "base_url": "https://opencode.ai/inference/go/openai/v1",
                "model": "deepseek-v4.1-flash",
                "api_key": "oc_sk_test",
            },
        },
    )
    assert response.status_code == 200
    assert seen["session"] == "conv-123"
    assert seen["ua"] == "velxio-ai-panel/1.0"


def test_opencode_provider_generates_session_when_missing(monkeypatch):
    seen = {}

    def handler(request):
        seen["session"] = request.headers.get("x-opencode-session")
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "provider": {
                "base_url": "https://opencode.ai/inference/go/openai/v1",
                "model": "deepseek-v4.1-flash",
                "api_key": "oc_sk_test",
            },
        },
    )
    assert response.status_code == 200
    assert seen["session"]


def test_non_opencode_provider_omits_session(monkeypatch):
    seen = {}

    def handler(request):
        seen["session"] = request.headers.get("x-opencode-session")
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "session_id": "conv-123",
            "provider": {
                "base_url": "https://mine.test/v1",
                "model": "my/model",
                "api_key": "my-key",
            },
        },
    )
    assert response.status_code == 200
    assert seen["session"] is None


def test_chat_rejects_oversized_input(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat", json={"messages": [{"role": "user", "content": "x" * 250_000}]}
    )
    assert response.status_code == 413


def test_chat_passes_through_upstream_error(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    install_mock(
        monkeypatch, lambda request: httpx.Response(429, json={"error": "slow down"})
    )
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat", json={"messages": [{"role": "user", "content": "hi"}]}
    )
    assert response.status_code == 429
    assert response.json() == {"error": "slow down"}


def test_rate_limit(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    monkeypatch.setenv("VELXIO_AI_REQUESTS_PER_MINUTE", "1")
    install_mock(
        monkeypatch, lambda request: httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))
    )
    client = TestClient(make_app())
    body = {"messages": [{"role": "user", "content": "hi"}]}
    assert client.post("/api/ai/chat", json=body).status_code == 200
    assert client.post("/api/ai/chat", json=body).status_code == 429


def test_validate_accepts_the_panel_tool_set():
    """The panel sends 34 tools; the old 32-tool guard rejected every turn."""
    tools = [
        {"type": "function", "function": {"name": f"tool{i}", "parameters": {}}}
        for i in range(34)
    ]
    ai_routes._validate(
        ai_routes.ChatRequest(
            messages=[{"role": "user", "content": "build"}],
            tools=tools,
        )
    )

    too_many = tools * 2
    with pytest.raises(HTTPException) as raised:
        ai_routes._validate(
            ai_routes.ChatRequest(
                messages=[{"role": "user", "content": "build"}],
                tools=too_many,
            )
        )
    assert raised.value.status_code == 422
