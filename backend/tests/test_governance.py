import json
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app import ai, db, governance, guardrails, provider_connections, uc
from app.main import app
from app.routers import catalog, governance as routes


class GovernanceTest(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(db, "settings", replace(db.settings, state_db=str(Path(tmp) / "workspace.db"))))
        self.enterContext(patch.object(db, "_conn", None))
        self.addCleanup(self.close_database)
        self.admin = TestClient(app)
        self.reader = TestClient(app)
        self.client = TestClient(app)
        for client in (self.admin, self.reader, self.client):
            self.addCleanup(client.close)
        self.system_header = {governance.REQUEST_HEADER: "workspace"}

    @staticmethod
    def close_database():
        if db._conn is not None:
            db._conn.close()

    def sign_in(self, client, name):
        response = client.post("/api/auth/login", headers=self.system_header,
                               json={"username": name, "password": "governance-test-password"})
        self.assertEqual(response.status_code, 200, response.text)
        return response

    def bootstrap(self):
        governance.bootstrap_admin("admin", "governance-test-password")
        return self.sign_in(self.admin, "admin").json()["principal"]["id"]

    def create_identity(self, name, kind):
        data = {"name": name, "kind": kind}
        if kind == "user":
            data["password"] = "governance-test-password"
        response = self.admin.post("/api/governance/principals", headers=self.system_header, json=data)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def grant(self, subject_type, subject_id, level, path, privilege):
        response = self.admin.post("/api/governance/grants", headers=self.system_header, json={
            "subject_type": subject_type, "subject_id": subject_id, "level": level, "path": path, "privilege": privilege,
        })
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def test_workspace_requires_sign_in_and_preserves_last_admin(self):
        self.assertEqual(self.client.get("/api/auth/status").json(), {"enabled": False, "principal": None})
        admin_id = self.bootstrap()
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        self.assertEqual(self.client.get("/api/compute/health").status_code, 401)
        self.assertEqual(self.client.get("/api/workspace/recents").status_code, 401)
        self.assertEqual(self.admin.post("/api/governance/roles", json={"name": "blocked"}).status_code, 403)
        response = self.admin.patch(f"/api/governance/principals/{admin_id}", headers=self.system_header, json={"enabled": False})
        self.assertEqual(response.status_code, 409)
        governance.recover_admin("admin", "new-governance-test-password")
        self.assertEqual(self.admin.get("/api/governance").status_code, 401)
        response = self.admin.post("/api/auth/login", headers=self.system_header,
                                   json={"username": "admin", "password": "new-governance-test-password"})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(any(event["action"] == "administrator_recovered" for event in self.admin.get("/api/governance/audit").json()))

    def test_role_select_filters_catalog_retains_stable_grant_and_revokes_immediately(self):
        self.bootstrap()
        reader_id = self.create_identity("reader", "user")
        role = self.admin.post("/api/governance/roles", headers=self.system_header, json={"name": "data-readers"}).json()
        response = self.admin.put(f"/api/governance/principals/{reader_id}/roles", headers=self.system_header,
                                  json={"role_ids": [role["id"]]})
        self.assertEqual(response.status_code, 200)
        session = self.sign_in(self.reader, "reader")
        self.assertIn("HttpOnly", session.headers["set-cookie"])
        self.assertIn("SameSite=strict", session.headers["set-cookie"])
        self.assertEqual(self.reader.post("/api/sql/execute", headers=self.system_header, json={"sql": "SELECT 1"}).status_code, 403)
        self.assertEqual(self.reader.get("/api/governance").status_code, 403)

        table = {"name": "public_data", "table_id": "original", "storage_location": "internal://data", "columns": [{"name": "n"}]}
        neighbors = [table, {"name": "private_data", "table_id": "private"}]
        path = "unity.reporting.public_data"
        objects = "/api/catalog/catalogs/unity/schemas/reporting/objects"
        sample = f"/api/catalog/tables/{path}/sample"
        resolver = AsyncMock(return_value=table)
        self.enterContext(patch.dict(governance._RESOURCE_GETTERS, {"table": resolver}))
        self.enterContext(patch.object(uc, "list_tables", AsyncMock(return_value=neighbors)))
        run = self.enterContext(patch.object(catalog, "_run", return_value={"rows": [[7]]}))

        self.grant("role", role["id"], "table", path, "browse")
        visible = self.reader.get(objects).json()["tables"]
        self.assertEqual([row["name"] for row in visible], ["public_data"])
        self.assertNotIn("storage_location", visible[0])
        self.assertEqual(self.reader.get(sample).status_code, 403)
        grant_id = self.grant("role", role["id"], "table", path, "select")
        self.assertEqual(self.reader.get(sample).json()["rows"], [[7]])
        run.assert_called_once_with("SELECT * FROM `unity`.`reporting`.`public_data` LIMIT 100", 100)
        resolver.return_value = {**table, "table_id": "replacement"}
        self.assertEqual(self.reader.get(sample).status_code, 403)
        resolver.return_value = table
        self.assertEqual(self.admin.delete(f"/api/governance/grants/{grant_id}", headers=self.system_header).status_code, 200)
        self.assertEqual(self.reader.get(sample).status_code, 403)

    def test_job_trigger_uses_saved_defaults_and_revoked_token_fails(self):
        self.bootstrap()
        identity = self.create_identity("automation", "service")
        response = self.admin.post(f"/api/governance/principals/{identity}/tokens", headers=self.system_header,
                                   json={"label": "CI", "days": 1})
        self.assertEqual(response.status_code, 201, response.text)
        credential = response.json()
        bearer = {"Authorization": "Bearer " + credential["secret"]}
        db.execute("INSERT INTO jobs (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", ("job", "Approved job", db.now(), db.now()))
        endpoint = "/api/automation/jobs/job/run"

        self.assertEqual(self.client.post(endpoint, headers=bearer).status_code, 403)
        self.grant("principal", identity, "job", "job", "run")
        with patch.object(routes.orchestrator, "start_run", return_value={"id": "run", "status": "RUNNING", "trigger_params": {}}) as start:
            response = self.client.post(endpoint, headers=bearer, json={"parameters": {"name": "ignored"}})
            self.assertEqual(response.status_code, 202)
            self.assertEqual(response.json(), {"id": "run", "status": "RUNNING"})
            start.assert_called_once_with("job", trigger="service:automation", allow_queue=False)
        self.assertEqual(self.client.get("/api/jobs/runs/detail/run", headers=bearer).status_code, 403)
        revoked = self.admin.delete(f"/api/governance/tokens/{credential['id']}", headers=self.system_header)
        self.assertEqual(revoked.status_code, 200)
        self.assertEqual(self.client.post(endpoint, headers=bearer).status_code, 401)
        audit = self.admin.get("/api/governance/audit").json()
        self.assertTrue(any(event["actor"] == "automation" and event["action"] == "run_approved_job" and event["status"] == 202 for event in audit))
        self.assertFalse(any(credential["secret"] in event["resource"] for event in audit))

    def issue_scoped_token(self, identity, **policy):
        response = self.admin.post(f"/api/governance/principals/{identity}/tokens", headers=self.system_header,
                                   json={"label": "Automation", **policy})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        credential = response.json()
        return credential, {"Authorization": "Bearer " + credential["secret"]}

    def add_job(self, job_id):
        db.execute("INSERT INTO jobs (id, name, created_at, updated_at, tasks, parameters) VALUES (?, ?, ?, ?, ?, ?)",
                   (job_id, job_id.title(), db.now(), db.now(),
                    db.dumps([{"key": "query", "type": "sql", "sql": "SELECT 1"}]),
                    db.dumps([{"name": "table", "default": "saved-default"}])))

    def test_scoped_tokens_are_independent_and_job_grants_are_live(self):
        self.bootstrap()
        identity = self.create_identity("automation", "service")
        self.add_job("daily")
        self.add_job("weekly")
        self.grant("principal", identity, "job", "daily", "run")
        weekly_grant = self.grant("principal", identity, "job", "weekly", "run")
        runner, runner_headers = self.issue_scoped_token(identity, template_id="job-runner", job_ids=["daily"])
        _, monitor = self.issue_scoped_token(identity, template_id="job-monitor")

        catalog_info = self.admin.get("/api/governance/api-scopes").json()
        self.assertIn("job-runner", [template["id"] for template in catalog_info["templates"]])
        self.assertEqual(self.client.get("/api/automation/token", headers=runner_headers).json()["scopes"],
                         ["jobs:run", "jobs:status"])
        self.assertEqual([job["id"] for job in self.client.get("/api/automation/jobs", headers=runner_headers).json()], ["daily"])
        self.assertEqual([job["id"] for job in self.client.get("/api/automation/jobs", headers=monitor).json()], ["daily", "weekly"])
        self.assertEqual(self.client.post("/api/automation/jobs/weekly/run", headers=runner_headers).status_code, 403)
        self.assertEqual(self.client.post("/api/automation/jobs/daily/run", headers=monitor).status_code, 403)
        self.assertEqual(self.client.get("/api/jobs", headers=runner_headers).status_code, 403)
        self.assertEqual(self.client.post("/api/sql/execute", headers=runner_headers, json={"sql": "SELECT 1"}).status_code, 403)

        # A regular run executes through the existing orchestrator. Keep the
        # detached worker local to this test so it cannot reach Spark.
        with patch.object(routes.orchestrator, "threading") as worker:
            started = self.client.post("/api/automation/jobs/daily/run", headers=runner_headers,
                                       json={"parameters": {"table": "ignored-override"}})
            self.assertEqual(started.status_code, 202, started.text)
            worker.Thread.return_value.start.assert_called_once()
        run_id = started.json()["id"]
        self.assertEqual(db.loads(db.query_one("SELECT trigger_params FROM job_runs WHERE id = ?", (run_id,))["trigger_params"], {}),
                         {"table": "saved-default"})
        location = started.headers["location"]
        status = self.client.get(location, headers=monitor).json()
        self.assertEqual(status["task_runs"][0]["key"], "query")
        self.assertNotIn("trigger_params", status)
        self.assertNotIn("error", status["task_runs"][0])
        self.assertNotIn("output", status["task_runs"][0])
        self.assertEqual(self.client.get("/api/automation/jobs/weekly/runs/" + run_id, headers=monitor).status_code, 404)
        listed = self.client.get("/api/automation/jobs/daily/runs?status=running&limit=1", headers=monitor).json()
        self.assertEqual([run["id"] for run in listed], [run_id])
        self.assertEqual(self.client.post(location + "/cancel", headers=runner_headers).status_code, 403)

        self.admin.delete(f"/api/governance/grants/{weekly_grant}", headers=self.system_header)
        self.assertEqual(self.client.get("/api/automation/jobs/weekly/runs", headers=monitor).status_code, 403)
        tokens = self.admin.get("/api/governance").json()["tokens"]
        self.assertEqual(next(token for token in tokens if token["id"] == runner["id"])["job_ids"], ["daily"])
        self.assertNotIn(runner["secret"], str(tokens))
        self.assertEqual(self.admin.delete(f"/api/governance/tokens/{runner['id']}", headers=self.system_header).status_code, 200)
        self.assertEqual(self.client.get(location, headers=runner_headers).status_code, 401)
        self.assertEqual(self.client.get(location, headers=monitor).status_code, 200)

    def test_job_operator_can_cancel_queue_and_repair_own_runs(self):
        self.bootstrap()
        identity = self.create_identity("automation", "service")
        self.add_job("daily")
        self.grant("principal", identity, "job", "daily", "run")
        _, headers = self.issue_scoped_token(identity, template_id="job-operator")
        with patch.object(routes.orchestrator, "threading"):
            first = self.client.post("/api/automation/jobs/daily/run", headers=headers).json()["id"]
        queued = self.client.post("/api/automation/jobs/daily/run", headers=headers)
        self.assertEqual(queued.json()["status"], "QUEUED")
        path = queued.headers["location"]
        self.assertEqual(self.client.post(path + "/cancel", headers=headers).status_code, 202)
        self.assertEqual(self.client.get(path, headers=headers).json()["status"], "CANCELED")
        db.execute("UPDATE job_runs SET status='FAILED', task_runs=?, trigger='manual' WHERE id=?",
                   (db.dumps([{"key": "query", "status": "FAILED"}]), first))
        first_run = f"/api/automation/jobs/daily/runs/{first}"
        self.assertEqual(self.client.post(first_run + "/repair", headers=headers).status_code, 403)
        self.assertEqual(self.client.post(first_run + "/cancel", headers=headers).status_code, 403)
        db.execute("UPDATE job_runs SET trigger='service:automation' WHERE id=?", (first,))
        with patch.object(routes.orchestrator, "threading") as worker:
            result = self.client.post(first_run + "/repair", headers=headers)
            self.assertEqual(result.status_code, 202, result.text)
            self.assertEqual(result.json()["repair_count"], 1)
            worker.Thread.return_value.start.assert_called_once()
        self.assertEqual(self.client.post(first_run + "/repair", headers=headers).status_code, 409)

    def test_scoped_credentials_fail_closed_and_access_admin_remains_session_only(self):
        self.bootstrap()
        identity = self.create_identity("automation", "service")
        endpoint = f"/api/governance/principals/{identity}/tokens"
        for policy in ({"scopes": ["typo"]}, {"template_id": "typo"}, {"scopes": []},
                       {"template_id": "job-monitor", "job_ids": ["unknown"]}, {"job_ids": ["unknown"]}):
            with self.subTest(policy=policy):
                response = self.admin.post(endpoint, headers=self.system_header, json={"label": "Invalid", **policy})
                self.assertEqual(response.status_code, 422, response.text)
        token, headers = self.issue_scoped_token(identity, template_id="workspace-admin", scopes=["jobs:read"])
        self.assertEqual(self.client.get("/api/jobs", headers=headers).status_code, 200)
        self.assertEqual(self.client.get("/api/workspace/summary", headers=headers).status_code, 403)

        _, broad = self.issue_scoped_token(identity, template_id="workspace-admin")
        self.assertEqual(self.client.get("/api/jobs", headers=broad).status_code, 200)
        self.assertEqual(self.client.get("/api/governance", headers=broad).status_code, 403)
        self.assertEqual(self.client.post(endpoint, headers=broad, json={"label": "New"}).status_code, 403)
        self.assertEqual(self.client.post("/api/auth/logout", headers=broad).status_code, 403)

        db.execute("DELETE FROM app_settings WHERE key = ?", ("api-token:" + token["id"],))
        self.assertEqual(self.client.get("/api/jobs", headers=headers).status_code, 401)
        with patch.object(governance, "enabled", return_value=False):
            self.assertEqual(self.client.get("/api/jobs", headers=headers).status_code, 403)
        self.admin.patch(f"/api/governance/principals/{identity}", headers=self.system_header, json={"enabled": False})
        self.assertEqual(self.client.get("/api/jobs", headers=broad).status_code, 401)

    def test_catalog_scope_and_catalog_grant_are_both_required(self):
        self.bootstrap()
        identity = self.create_identity("reader", "service")
        _, browse = self.issue_scoped_token(identity, template_id="catalog-reader")
        _, select = self.issue_scoped_token(identity, template_id="data-reader")
        self.enterContext(patch.dict(governance._RESOURCE_GETTERS, {"table": AsyncMock(return_value={"table_id": "test-table"})}))
        self.enterContext(patch.object(catalog, "_run", return_value={"rows": [[1]]}))
        table = "main.public.test"
        path = f"/api/catalog/tables/{table}/sample"
        self.assertEqual(self.client.get(path, headers=select).status_code, 403)
        self.grant("principal", identity, "table", table, "select")
        self.assertEqual(self.client.get(path, headers=browse).status_code, 403)
        self.assertEqual(self.client.get(path, headers=select).json()["rows"], [[1]])

    def test_openapi_classifies_every_operation(self):
        from app import api_scopes

        schema = self.client.get("/openapi.json").json()
        operations = {f"{method.upper()} {path}": operation for path, methods in schema["paths"].items()
                      for method, operation in methods.items()}
        expected = set(api_scopes.ROUTE_SCOPES) | api_scopes.PUBLIC_OPERATIONS | api_scopes.SESSION_OPERATIONS | {api_scopes.TOKEN_INFO}
        self.assertEqual(set(operations), expected)
        self.assertEqual(set(api_scopes.ROUTE_SCOPES.values()) | {"catalog:all"}, set(api_scopes.SCOPES))
        for name, scope in api_scopes.ROUTE_SCOPES.items():
            self.assertEqual(operations[name]["x-boathouse-scope"], scope)
        self.assertEqual(operations["GET /api/automation/jobs"]["security"], [{"BoathouseToken": []}])
        self.assertEqual(operations["GET /api/governance"]["security"], [{"WorkspaceSession": []}])

    def test_scoped_ai_edit_requires_a_bound_identity_and_surface(self):
        self.bootstrap()
        identity = self.create_identity("editor-bot", "service")
        _, headers = self.issue_scoped_token(identity, template_id="ai-service")
        guardrails.ensure_defaults()

        prompts = []

        async def generate(connection, model, prompt, effort=""):
            prompts.append(prompt)
            yield {"type": "done", "output": "SELECT 2", "usage": {}, "duration_ms": 1}

        self.enterContext(patch.object(provider_connections, "connection", return_value={"id": "test-provider"}))
        self.enterContext(patch.object(provider_connections, "generate", generate))
        self.enterContext(patch.object(ai, "active", return_value={
            "provider": "test-provider", "model": "m", "reasoning_effort": "",
        }))

        def edit(**options):
            result = self.client.post("/api/ai/edit", headers=headers, json={"source": "SELECT 1", **options})
            self.assertEqual(result.status_code, 200, result.text)
            return [json.loads(chunk[5:]) for chunk in result.text.split("\n\n") if chunk.startswith("data:")][-1]

        self.assertEqual(edit(surface="sql-editor")["guardrails"]["status"], 403)
        original = next(row for row in guardrails.list_identities() if row["name"] == "Read-only analyst")
        db.execute("UPDATE ai_identities SET principal_ids = ?, surfaces = ? WHERE id = ?",
                   (db.dumps([identity]), db.dumps(["sql-editor"]), original["id"]))
        self.assertEqual(edit(surface="notebook")["guardrails"]["status"], 403)
        self.assertEqual(edit(surface="sql-editor", identity_id="unassigned")["guardrails"]["status"], 403)
        self.assertEqual(prompts, [])

        info = self.client.get("/api/automation/token", headers=headers).json()
        self.assertEqual([item["id"] for item in info["ai_identities"]], [original["id"]])
        allowed = edit(surface="sql-editor")
        self.assertEqual(allowed["type"], "done", allowed)
        self.assertEqual(allowed["guardrails"]["identity"]["name"], "Read-only analyst")
        self.assertEqual(len(prompts), 1)
