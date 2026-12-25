"""The check must catch what went wrong before: cd tools/demo && python3 -m unittest test_check_demo"""
import copy
import json
import unittest
from pathlib import Path

import check_demo

PLAN = json.loads((Path(__file__).parent / "manifest.json").read_text())


class Plan(unittest.TestCase):
    def test_published_plan_is_complete(self):
        self.assertEqual(check_demo.check_plan(PLAN), [])

    def test_a_tab_without_a_chapter_fails(self):
        plan = copy.deepcopy(PLAN)
        plan["videos"]["tour"]["chapters"] = [
            c for c in plan["videos"]["tour"]["chapters"] if c.get("tab") != "Documents"]
        self.assertIn("Documents", " ".join(check_demo.check_plan(plan)))

    def test_dropping_something_silently_fails(self):
        plan = copy.deepcopy(PLAN)
        del plan["videos"]["team"]
        self.assertTrue(check_demo.check_removed(PLAN, plan))
        plan["removed"] = [{"what": "video: team", "why": ""}, {"what": "team", "why": ""}]
        self.assertTrue(check_demo.check_removed(PLAN, plan), "a reason is required")
        for r in plan["removed"]:
            r["why"] = "replaced by a longer one"
        self.assertEqual(check_demo.check_removed(PLAN, plan), [])

    def test_errors_seen_in_the_old_video_are_known(self):
        import re
        for text in ("LanceDB index is not ready", "Index is syncing", "Success: 1 | Failed: 1",
                     "features are available with a Team or Organization license"):
            self.assertTrue(any(re.search(p, text, re.I) for p in PLAN["never_on_screen"]), text)
        self.assertFalse(any(re.search(p, "Success: 2 | Failed: 0", re.I) for p in PLAN["never_on_screen"]))


if __name__ == "__main__":
    unittest.main()
