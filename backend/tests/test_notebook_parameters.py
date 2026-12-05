import unittest

from app.kernel import Widgets
from app.spark import _bind_string_parameters


class NotebookParametersTest(unittest.TestCase):
    def test_widget_defaults_do_not_override_job_parameters(self):
        first = Widgets({"region": "run override"})
        first.text("region", "interactive default")
        first.text("edition", "preview")
        self.assertEqual(first.getAll(), {"region": "run override", "edition": "preview"})

        second = Widgets()
        second.text("region", "interactive default")
        self.assertEqual(second.get("region"), "interactive default")
        self.assertNotIn("edition", second.getAll())

    def test_spark_41_only_binds_markers_outside_comments_and_literals(self):
        source = """SELECT :region AS name, ':region', ":region", r':region', `:region`, 2::INT, :missing
-- :region
/* first /* nested :region */ still a comment :region */ WHERE name = :region"""
        value = "Côte d'Ivoire \\ QA"
        literal = f"CAST(X'{value.encode().hex()}' AS STRING)"
        expected = source.replace("SELECT :region", f"SELECT {literal}").replace("= :region", f"= {literal}")
        self.assertEqual(_bind_string_parameters(source, {"region": value}), expected)
