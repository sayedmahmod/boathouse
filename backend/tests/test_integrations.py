import io
import json
import tarfile
import tempfile
import time
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app import compute_connections, db, governance, provider_connections, spark
from app.main import app


class IntegrationTest(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(db, "settings", replace(db.settings, state_db=str(self.directory / "state.db"))))
        self.enterContext(patch.object(db, "_conn", None))
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.addCleanup(self.close_database)

    @staticmethod
    def close_database():
        if db._conn is not None:
            db._conn.close()

    def register(self, provider_id, model="fixture-model"):
        response = self.client.post("/api/integrations/models",
                                    json={"name": "Fixture", "provider_id": provider_id, "model": model})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def test_api_protocols_use_write_only_credentials(self):
        AsyncClient = httpx.AsyncClient
        for preset, path, headers, upstream_response in [
            ("openrouter", "/api/v1/chat/completions", {"Authorization": "Bearer test-secret"},
             {"choices": [{"message": {"content": "OpenRouter response"}}], "usage": {"prompt_tokens": 2}}),
            ("anthropic", "/v1/messages", {"x-api-key": "test-secret", "anthropic-version": "2023-06-01"},
             {"content": [{"type": "text", "text": "Anthropic response"}], "usage": {"input_tokens": 2}}),
        ]:
            with self.subTest(preset=preset):
                response = self.client.post("/api/integrations/providers", json={"preset": preset, "secret": "test-secret"})
                self.assertEqual(response.status_code, 201, response.text)
                self.assertNotIn("test-secret", response.text)
                provider_id = response.json()["id"]
                self.assertNotIn("test-secret", db.query_one("SELECT config FROM model_providers WHERE id = ?", (provider_id,))["config"])
                model_id = self.register(provider_id)

                def upstream(request):
                    self.assertEqual(request.url.path, path)
                    for key, value in headers.items():
                        self.assertEqual(request.headers.get(key), value)
                    request_data = json.loads(request.content)
                    self.assertEqual(request_data["model"], "fixture-model")
                    self.assertEqual(request_data["messages"], [{"role": "user", "content": "Check the protocol"}])
                    if preset == "anthropic":
                        self.assertGreater(request_data["max_tokens"], 0)
                    return httpx.Response(200, json=upstream_response)

                with patch.object(provider_connections.httpx, "AsyncClient",
                                  side_effect=lambda **kwargs: AsyncClient(transport=httpx.MockTransport(upstream), **kwargs)):
                    result = self.client.post(f"/api/integrations/models/{model_id}/generate", json={"prompt": "Check the protocol"})
                self.assertEqual(result.status_code, 200, result.text)
                self.assertTrue(result.json()["output"].endswith(" response"))
                self.assertEqual(result.json()["usage"]["input_tokens"], 2)
                self.assertEqual(self.client.delete(f"/api/integrations/providers/{provider_id}").status_code, 400)

        listed = self.client.get("/api/integrations/providers")
        self.assertNotIn("test-secret", listed.text)
        self.assertNotIn("encrypted", listed.text)
        invalid = self.client.post("/api/integrations/providers", json={"preset": "invalid", "secret": "test-secret"})
        self.assertEqual(invalid.status_code, 422)
        self.assertNotIn("test-secret", invalid.text)

    def test_local_adapter_executes_and_is_selectable_for_ai_edits(self):
        example = Path(__file__).resolve().parents[2] / "model-adapters" / "example.py"
        (self.directory / "echo.json").write_text(json.dumps({
            "protocol": provider_connections.PROTOCOL, "name": "Echo fixture",
            "argv": [str(example)], "models": ["example-text"],
        }))
        with patch.dict("os.environ", {"LAKEHOUSE_ADAPTER_DIR": str(self.directory)}):
            provider_id = self.client.post("/api/integrations/providers", json={"preset": "cli", "adapter": "echo"}).json()["id"]
            self.assertEqual(self.client.get(f"/api/integrations/providers/{provider_id}/models").json()[0]["id"], "example-text")
            model_id = self.register(provider_id, "example-text")
            response = self.client.post(f"/api/integrations/models/{model_id}/generate", json={"prompt": "SELECT 42"})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["output"], "SELECT 42")
            response = self.client.put("/api/ai/settings", json={"provider": provider_id})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["active"]["model"], "example-text")

    def test_sql_background_execution_keeps_its_selected_compute_target(self):
        response = self.client.post("/api/integrations/compute", json={
            "name": "Fixture target", "kind": "aws", "transport": "connect", "endpoint": "sc://127.0.0.1:15010",
        })
        self.assertEqual(response.status_code, 201, response.text)
        target_id = response.json()["id"]

        def execute(sql, **kwargs):
            self.assertEqual(compute_connections.active()["id"], target_id)
            return {"columns": [], "rows": [], "row_count": 0, "truncated": False}

        with patch.object(spark, "run_sql", side_effect=execute):
            response = self.client.post("/api/sql/execute", json={"sql": "SELECT 1", "compute_id": target_id})
            self.assertEqual(response.status_code, 200, response.text)
            query_id = response.json()["id"]
            status = self.client.get(f"/api/sql/queries/{query_id}").json()
            for _ in range(50):
                if status["status"] != "RUNNING":
                    break
                time.sleep(.02)
                status = self.client.get(f"/api/sql/queries/{query_id}").json()
        self.assertEqual(status["status"], "FINISHED", status)
        self.assertEqual(status["compute_id"], target_id)
        self.assertEqual(self.client.get("/api/sql/history").json()[0]["compute_id"], target_id)
        self.assertEqual(self.client.post("/api/sql/execute", json={"sql": "SELECT 1", "compute_id": "missing"}).status_code, 404)
        self.assertEqual(self.client.post("/api/integrations/compute", json={
            "name": "Plain remote", "kind": "aws", "transport": "connect", "endpoint": "sc://spark.example.com:15002",
        }).status_code, 400)

    def test_compute_kit_contains_only_deployable_files_and_settings_require_sign_in(self):
        response = self.client.get("/api/integrations/compute-kit.tar.gz")
        self.assertEqual(response.status_code, 200)
        with tarfile.open(fileobj=io.BytesIO(response.content), mode="r:gz") as archive:
            self.assertEqual(set(archive.getnames()), {
                "compute-kit/README.md", "compute-kit/compose.yaml", "compute-kit/deploy.sh", "compute-kit/env.example",
                "compute-kit/spark-connect",
            })
        governance.bootstrap_admin("fixture", "fixture-password")
        self.assertEqual(self.client.get("/api/integrations/providers").status_code, 401)
        self.assertEqual(self.client.get("/api/integrations/compute").status_code, 401)
