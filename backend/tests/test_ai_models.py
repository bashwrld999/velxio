import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.ai import routes as ai_routes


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
        "VELXIO_AI_MODELS",
        "VELXIO_AI_MAX_OUTPUT_TOKENS",
        "VELXIO_AI_MAX_CONCURRENT",
        "VELXIO_AI_REQUESTS_PER_MINUTE",
        "VELXIO_AI_ALLOW_HTTP",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(ai_routes, "_rate_buckets", {})
    monkeypatch.setattr(ai_routes, "_in_flight", 0)
    monkeypatch.setattr(ai_routes, "_models_cache", {})


def install_mock(monkeypatch, handler):
    real_factory = httpx.AsyncClient

    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_factory(*args, **kwargs)

    monkeypatch.setattr(ai_routes, "_client_factory", factory)


def server_env(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_API_KEY", "secret-key")
    monkeypatch.setenv("VELXIO_AI_MODEL", "default/model")


def test_models_normalizes_opencode_shape(monkeypatch):
    server_env(monkeypatch)

    def handler(request):
        assert str(request.url) == "https://provider.test/v1/models"
        assert request.headers.get("authorization") == "Bearer secret-key"
        return httpx.Response(
            200,
            json={
                "object": "list",
                "data": [
                    {
                        "id": "m1",
                        "name": "Model 1",
                        "type": "chat",
                        "limit": {"context": 1000000, "output": 32000},
                        "capabilities": {
                            "tools": {"supported": True},
                            "reasoning": {"supported": True},
                        },
                        "cost": {
                            "text": {
                                "input": {"price": 0.15},
                                "output": {"price": 0.6},
                            }
                        },
                    }
                ],
            },
        )

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post("/api/ai/models", json={})
    assert response.status_code == 200
    body = response.json()
    assert body["source"] == "server"
    assert body["restricted"] is False
    assert body["models"] == [
        {
            "id": "m1",
            "name": "Model 1",
            "context": 1000000,
            "max_output": 32000,
            "tools": True,
            "reasoning": True,
            "input_price": 0.15,
            "output_price": 0.6,
        }
    ]


def test_models_normalizes_openrouter_pricing_and_skips_non_chat(monkeypatch):
    server_env(monkeypatch)

    def handler(request):
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "a",
                        "pricing": {"prompt": "0.000001", "completion": "0.000002"},
                    },
                    {"id": "e", "type": "embedding"},
                ]
            },
        )

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    body = client.post("/api/ai/models", json={}).json()
    assert [model["id"] for model in body["models"]] == ["a"]
    model = body["models"][0]
    assert model["name"] == "a"
    assert model["context"] is None
    assert model["max_output"] is None
    assert model["tools"] is None
    assert model["input_price"] == 1.0
    assert model["output_price"] == 2.0


def test_models_uses_allowlist_and_caches(monkeypatch):
    server_env(monkeypatch)
    monkeypatch.setenv("VELXIO_AI_MODELS", "a")
    calls = []

    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(
            200,
            json={"data": [{"id": "a"}, {"id": "b"}]},
        )

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    first = client.post("/api/ai/models", json={})
    second = client.post("/api/ai/models", json={})
    assert first.status_code == 200
    assert first.json()["restricted"] is True
    assert [model["id"] for model in first.json()["models"]] == ["a"]
    assert second.json()["models"] == first.json()["models"]
    assert len(calls) == 1


def test_models_falls_back_to_allowlist_when_upstream_fails(monkeypatch):
    server_env(monkeypatch)
    monkeypatch.setenv("VELXIO_AI_MODELS", "a,b")

    def handler(request):
        return httpx.Response(500, json={"error": "boom"})

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post("/api/ai/models", json={})
    assert response.status_code == 200
    body = response.json()
    assert body["restricted"] is True
    assert [model["id"] for model in body["models"]] == ["a", "b"]
    assert body["models"][0]["context"] is None


def test_models_requires_a_provider():
    client = TestClient(make_app())
    response = client.post("/api/ai/models", json={})
    assert response.status_code == 503


def test_models_custom_provider_validates_url():
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/models",
        json={"provider": {"base_url": "http://localhost:11434/v1"}},
    )
    assert response.status_code == 422


def test_chat_honors_requested_model_when_cached(monkeypatch):
    server_env(monkeypatch)
    chat_body = {}

    def handler(request):
        if request.method == "GET":
            return httpx.Response(200, json={"data": [{"id": "a"}, {"id": "b"}]})
        chat_body.update(json.loads(request.content))
        return httpx.Response(
            200, stream=httpx.ByteStream(b"data: [DONE]\n\n")
        )

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    assert client.post("/api/ai/models", json={}).status_code == 200
    response = client.post(
        "/api/ai/chat",
        json={"messages": [{"role": "user", "content": "hi"}], "model": "b"},
    )
    assert response.status_code == 200
    assert chat_body["model"] == "b"


def test_chat_rejects_model_missing_from_cached_list(monkeypatch):
    server_env(monkeypatch)
    calls = []

    def handler(request):
        if request.method == "GET":
            return httpx.Response(200, json={"data": [{"id": "a"}, {"id": "b"}]})
        calls.append(request)
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    assert client.post("/api/ai/models", json={}).status_code == 200
    response = client.post(
        "/api/ai/chat",
        json={"messages": [{"role": "user", "content": "hi"}], "model": "z"},
    )
    assert response.status_code == 422
    assert "not available" in response.json()["detail"]
    assert calls == []


def test_chat_allowlist_rejects_other_models(monkeypatch):
    server_env(monkeypatch)
    monkeypatch.setenv("VELXIO_AI_MODELS", "a")
    chat_body = {}

    def handler(request):
        chat_body.update(json.loads(request.content))
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    rejected = client.post(
        "/api/ai/chat",
        json={"messages": [{"role": "user", "content": "hi"}], "model": "b"},
    )
    assert rejected.status_code == 422
    accepted = client.post(
        "/api/ai/chat",
        json={"messages": [{"role": "user", "content": "hi"}], "model": "a"},
    )
    assert accepted.status_code == 200
    assert chat_body["model"] == "a"


def test_chat_adds_stream_options_and_retries_without_it(monkeypatch):
    server_env(monkeypatch)
    seen = []

    def handler(request):
        body = json.loads(request.content)
        seen.append(body)
        if "stream_options" in body:
            return httpx.Response(
                400,
                json={"error": {"message": "stream_options is not supported"}},
            )
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat",
        json={"messages": [{"role": "user", "content": "hi"}]},
    )
    assert response.status_code == 200
    assert len(seen) == 2
    assert seen[0]["stream_options"] == {"include_usage": True}
    assert "stream_options" not in seen[1]


def test_chat_accepts_a_cached_vertex_style_model_id(monkeypatch):
    server_env(monkeypatch)
    chat_body = {}

    def handler(request):
        if request.method == "GET":
            return httpx.Response(
                200,
                json={"data": [{"id": "claude-3-5-sonnet@20240620"}]},
            )
        chat_body.update(json.loads(request.content))
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    assert client.post("/api/ai/models", json={}).status_code == 200
    response = client.post(
        "/api/ai/chat",
        json={
            "messages": [{"role": "user", "content": "hi"}],
            "model": "claude-3-5-sonnet@20240620",
        },
    )
    assert response.status_code == 200
    assert chat_body["model"] == "claude-3-5-sonnet@20240620"


def test_chat_default_is_not_pattern_checked(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "claude-3-5-sonnet@20240620")
    seen = {}

    def handler(request):
        seen.update(json.loads(request.content))
        return httpx.Response(200, stream=httpx.ByteStream(b"data: [DONE]\n\n"))

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/chat", json={"messages": [{"role": "user", "content": "hi"}]}
    )
    assert response.status_code == 200
    assert seen["model"] == "claude-3-5-sonnet@20240620"


def test_models_ignores_the_server_allowlist_for_a_custom_provider(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_MODELS", "server-only")

    def handler(request):
        return httpx.Response(200, json={"data": [{"id": "my-model"}]})

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post(
        "/api/ai/models",
        json={"provider": {"base_url": "https://mine.test/v1", "api_key": "k"}},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["restricted"] is False
    assert [model["id"] for model in body["models"]] == ["my-model"]


def test_models_cache_is_capped(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_REQUESTS_PER_MINUTE", "100")

    def handler(request):
        return httpx.Response(200, json={"data": [{"id": "m"}]})

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    for index in range(40):
        response = client.post(
            "/api/ai/models",
            json={"provider": {"base_url": f"https://provider-{index}.test/v1"}},
        )
        assert response.status_code == 200
    assert len(ai_routes._models_cache) <= ai_routes._MODELS_CACHE_LIMIT
