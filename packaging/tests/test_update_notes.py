"""Verify release-specific updater text without contacting GitHub or publishing anything."""

import json
import os
import shutil
import subprocess
import sys
import unittest
from itertools import takewhile
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import dedent

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "packaging"))
from update_notes import update_notes

PREVIOUS = "## [Unreleased]\n### Fixed\n- Previous change\n  on two lines.\n"


class UpdateNotesTests(unittest.TestCase):
    """The update dialog should describe only changes in the offered release."""

    def test_exact_version_takes_priority_even_without_a_baseline(self):
        current = "## [Unreleased]\n- Later\n## [1.20] - today\n- Other\n## [1.2] - today\n- New\n## [1.1]\n- Old"
        self.assertEqual(update_notes("1.2", current, ""), "• New")

    def test_folds_wrapped_bullets_and_skips_old_and_duplicate_entries(self):
        current = PREVIOUS + "- One new\n  change.\n- One new change.\n## [Unreleased]\n- Stale"
        self.assertEqual(update_notes("1.2", current, PREVIOUS), "• One new change.")

    def test_missing_baseline_or_no_changes_does_not_republish_history(self):
        for baseline in ("", "## [0.3]\n- Older", PREVIOUS):
            self.assertEqual(update_notes("1.2", PREVIOUS, baseline), "")

    def test_limits_both_count_and_length(self):
        current = PREVIOUS + "".join(f"- {n} " + "word " * 100 + "\n" for n in range(7))
        lines = update_notes("1.2", current, PREVIOUS).splitlines()
        self.assertEqual(len(lines), 5)
        self.assertTrue(all(len(line) <= 242 and line.endswith("…") for line in lines))


STUBS = """
gh() {
  case "$2" in
    view)
      if [[ "$3" != "$GITHUB_REF_NAME" ]]; then echo v1.0.1; return; fi
      if [[ "$DRAFT" == missing ]]; then return 1; fi
      echo "$DRAFT" ;;
    create) touch created ;;
    upload) printf '%s\\n' "$@" > uploaded ;;
    download)
      if [[ "$7" == latest.json ]]; then
        [[ "$3" == "$GITHUB_REF_NAME" && "$8" == --output ]] || exit 1
        cp feed.json "$9"
      else
        touch OyaFactory.app.tar.gz.sig OyaFactory-setup.exe.sig
        echo signed > OyaFactory.AppImage.sig
      fi ;;
    *) exit 1 ;;
  esac
}
git() {
  case "$1" in
    fetch) [[ "${@: -1}" == refs/tags/v1.0.1 ]] ;;
    show) cat baseline.md ;;
    *) exit 1 ;;
  esac
}
"""


@unittest.skipUnless(shutil.which("jq") and shutil.which("bash"), "release runner tools required")
class ManifestTests(unittest.TestCase):
    """Execute the actual release steps in a scratch checkout with a synthetic feed."""

    def setUp(self):
        folder = TemporaryDirectory(prefix="update notes ")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / "packaging").mkdir()
        shutil.copy(ROOT / "packaging/update_notes.py", self.root / "packaging")
        (self.root / "baseline.md").write_text(PREVIOUS)
        (self.root / "CHANGELOG.md").write_text(PREVIOUS)

    def run_script(self, script, draft):
        subprocess.run(["bash", "-e", "-c", STUBS + script], cwd=self.root, check=True, capture_output=True,
                       env={"PATH": os.environ["PATH"], "RUNNER_TEMP": str(self.root), "DRAFT": draft,
                            "GITHUB_OUTPUT": str(self.root / "output"),
                            "FEED": "sample/feed", "GITHUB_REF_NAME": "v1.0.3"})

    def run_step(self, name, draft):
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        body = workflow.split(f"- name: {name}\n", 1)[1].split("run: |\n", 1)[1]
        lines = takewhile(lambda line: not line or line.startswith("          "), body.splitlines())
        self.run_script(dedent("\n".join(lines)), draft)

    def manifest(self, draft="false"):
        for name in ("Collect changes for the update dialog", "Write latest.json"):
            self.run_step(name, draft)
        return json.loads((self.root / "out/latest.json").read_text())

    def test_only_new_or_draft_releases_start_builds(self):
        builds = (ROOT / ".github/workflows/release.yml").read_text().split("  publish:\n")[0]
        self.assertIn("current: ${{ steps.feed.outputs.draft }}", builds)
        self.assertEqual(builds.count("if: needs.draft.outputs.current == 'true'"), 5)
        self.assertNotIn("gh release upload", builds)
        self.assertEqual(builds.count("bash packaging/upload_draft.sh "), 5)
        for state, expected in (("false", "false"), ("true", "true"), ("missing", "true")):
            with self.subTest(state=state):
                self.run_step("Open a draft release on the feed", state)
                self.assertEqual((self.root / "output").read_text().splitlines()[-1], f"draft={expected}")
                self.assertEqual((self.root / "created").exists(), state == "missing")

    def test_retried_build_rechecks_the_feed_before_upload(self):
        script = 'set -- "two words.dmg"\n' + (ROOT / "packaging/upload_draft.sh").read_text()
        for state in ("false", "missing", "unknown"):
            with self.subTest(state=state), self.assertRaises(subprocess.CalledProcessError):
                self.run_script(script, state)
            self.assertFalse((self.root / "uploaded").exists())
        self.run_script(script, "true")
        self.assertIn("two words.dmg", (self.root / "uploaded").read_text().splitlines())

    def test_workflow_preserves_plain_text_and_signed_platforms(self):
        change = 'Quotes "stay", π, $(touch unexpected) and $HOME.'
        (self.root / "CHANGELOG.md").write_text(PREVIOUS + f"- {change}\n- Second line\n")
        manifest = self.manifest(draft="true")
        self.assertEqual(manifest["version"], "1.0.3")
        self.assertEqual(manifest["notes"], f"• {change}\n• Second line")
        self.assertFalse((self.root / "unexpected").exists())
        self.assertEqual(manifest["platforms"]["linux-x86_64"]["signature"], "signed")
        self.assertEqual(len(manifest["platforms"]), 4)

    def test_rerun_preserves_notes_from_the_published_version(self):
        notes = "• Original note\n• Published once"
        (self.root / "feed.json").write_text(json.dumps({"version": "1.0.3", "notes": notes}))
        self.assertEqual(self.manifest()["notes"], notes)

    def test_failed_download_or_invalid_manifest_stops_before_overwriting_notes(self):
        for data in (None, {"version": "1.0.2", "notes": "Old"}, {"version": "1.0.3", "notes": []}):
            with self.subTest(data=data):
                if data is not None:
                    (self.root / "feed.json").write_text(json.dumps(data))
                with self.assertRaises(subprocess.CalledProcessError):
                    self.manifest()
                self.assertFalse((self.root / "out/latest.json").exists())
