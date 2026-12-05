import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app import db, governance, uc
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
