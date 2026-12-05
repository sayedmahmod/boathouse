import sqlite3
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from app import db, orchestrator
from app.routers import dashboards


class DashboardVersionsTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        path = str(Path(tmp) / "workspace.db")
        self.enterContext(patch.object(db, "settings", replace(db.settings, state_db=path)))
        self.enterContext(patch.object(db, "_conn", None))
        self.addCleanup(self.close_database)
        self.path = path

    @staticmethod
    def close_database():
        if db._conn is not None:
            db._conn.close()

    async def test_old_dashboard_and_job_keep_publication_when_draft_is_saved(self):
        with sqlite3.connect(self.path) as conn:
            conn.execute("""CREATE TABLE dashboards (
                id TEXT PRIMARY KEY, name TEXT, description TEXT, folder_id TEXT,
                widgets TEXT, datasets TEXT, created_at TEXT, updated_at TEXT, favorite INTEGER
            )""")
            conn.execute(
                "INSERT INTO dashboards VALUES ('old', 'Original', '', NULL, '[]', ?, '', '', 0)",
                (db.dumps([{"key": "d", "name": "Data", "sql": "SELECT 1"}]),),
            )

        draft = dashboards.DashboardDefinition(name="Edited", datasets=[
            dashboards.DatasetIn(key="d", name="Data", sql="SELECT 2"),
        ])
        task = {"type": "dashboard", "dashboard_id": "old"}
        original = await dashboards.get_dashboard("old")
        self.assertEqual(original["published"]["name"], "Original")

        saved = await dashboards.save_draft("old", draft)
        self.assertEqual(saved["name"], "Edited")
        self.assertEqual(saved["published"], original["published"])
        self.assertEqual(orchestrator._statements_for(task), ["SELECT 1"])
        with patch.object(dashboards.queries, "run_blocking", return_value={"status": "FINISHED"}) as execute:
            await dashboards.refresh("old")
            execute.assert_called_once_with("SELECT 1", source="dashboard", source_id="old")

        published = await dashboards.publish_dashboard("old", draft)
        self.assertEqual(published["name"], published["published"]["name"])
        self.assertEqual(orchestrator._statements_for(task), ["SELECT 2"])

    async def test_draft_only_import_cannot_be_refreshed_as_published(self):
        dashboard = await dashboards.create_dashboard(dashboards.DashboardIn(name="Imported", draft_only=True))
        self.assertIsNone(dashboard["published"])
        with self.assertRaises(HTTPException) as error:
            await dashboards.refresh(dashboard["id"])
        self.assertEqual(error.exception.status_code, 409)

