import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


HELPER = Path(__file__).resolve().parents[1] / "mods/swifttree/linux-preview.py"


@unittest.skipUnless(sys.platform == "linux", "Linux preview helper")
class PreviewTest(unittest.TestCase):
    def read_preview(self, action, path, version, *args):
        result = subprocess.check_output(
            [sys.executable, str(HELPER), action, str(path), version, *map(str, args)],
        )
        return json.loads(result)

    def test_late_match_and_snapshot_change(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "Proof's text.txt"
            prefix = "Linux preview\n"
            match = "unique long match"
            line = 1502
            path.write_text(prefix + ("padding " * 100 + "\n") * 1500 + match, encoding="utf-8")
            first = self.read_preview("page", path, "", 0)
            self.assertTrue(first["text"].startswith(prefix))
            self.assertTrue(first["partial"])
            self.assertEqual(first["nextOffset"], 4096)
            version = first["version"]
            context = self.read_preview("match", path, version, line, 0)
            self.assertEqual(context["lines"][line - context["startLine"]], match)

            with path.open("a", encoding="utf-8") as handle:
                handle.write("\nchanged")
            self.assertIsNone(self.read_preview("match", path, version, line, 0))
            self.assertIsNone(self.read_preview("page", path, version, first["nextOffset"]))


if __name__ == "__main__":
    unittest.main()
