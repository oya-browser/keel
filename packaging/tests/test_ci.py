# Exercise the Windows desktop CI script without installing packages or running the real build.
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import textwrap
import unittest


WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml"


class DesktopGateTests(unittest.TestCase):
    """A later successful build must never mask a failed test command."""

    def test_failed_desktop_tests_stop_the_job_before_the_build(self):
        """Feed the workflow stub commands that fail only the unit-test invocation."""
        step = WORKFLOW.read_text().split("- name: Desktop app\n", 1)[1].split("- name:", 1)[0]
        settings, commands = step.split("run: |\n", 1)
        self.assertIn("shell: bash", settings)
        stubs = 'npm() { :; }\npnpm() { echo "$*"; if [[ "$*" == test ]]; then return 1; fi; }\n'
        with TemporaryDirectory() as scratch:
            run = subprocess.run(
                ["bash", "-c", stubs + textwrap.dedent(commands)], cwd=scratch,
                capture_output=True, text=True,
            )
        self.assertNotEqual(run.returncode, 0)
        self.assertEqual(run.stdout.splitlines()[-1], "test")
