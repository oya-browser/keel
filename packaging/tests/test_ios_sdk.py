"""Exercise the shared App Store preflight without requiring Xcode or signing credentials."""
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "ios-sdk.sh"


class DeviceSDK(unittest.TestCase):
    """Both local uploads and TestFlight builds must use an eligible device SDK."""

    def check(self, version):
        """Stand in for the runner's toolchain and insist on the physical device target."""
        with tempfile.TemporaryDirectory() as directory:
            for name, script in {
                "xcodebuild": 'test "$*" = "-version"',
                "xcrun": 'test "$*" = "--sdk iphoneos --show-sdk-version" && echo "$SDK"',
            }.items():
                tool = Path(directory) / name
                tool.write_text("#!/bin/sh\n" + script + "\n")
                tool.chmod(0o700)
            return subprocess.run(
                ["/bin/sh", SCRIPT], env={"PATH": directory, "SDK": version}, capture_output=True
            ).returncode

    def test_rejects_previous_and_unidentified_sdks(self):
        for version in ("26.2", "", "unknown"):
            with self.subTest(version=version):
                self.assertNotEqual(self.check(version), 0)

    def test_accepts_current_and_later_devices(self):
        for version in ("27.0", "27.2", "28.0"):
            with self.subTest(version=version):
                self.assertEqual(self.check(version), 0)
