"""Build plain-text desktop update notes from the tagged changelog, never from commit messages."""

import re
import sys
from pathlib import Path
from textwrap import shorten

MAX_CHANGES = 5
MAX_LENGTH = 240


def section(changelog, name):
    """Read only the first matching section. Older logs can have a second Unreleased heading."""
    heading = re.compile(r"^## \[" + re.escape(name) + r"\](?:\s|$)")
    changes = None
    for line in changelog.splitlines():
        if changes is None:
            if heading.match(line):
                changes = []
        elif line.startswith("## "):
            break
        elif line.startswith("- "):
            changes.append(line[2:].strip())
        elif line.startswith("  ") and changes:
            changes[-1] += " " + line.strip()
    return changes


def update_notes(version, current, previous):
    """Prefer the named release. Never publish the accumulated backlog without a baseline."""
    changes = section(current, version)
    if changes is None:
        baseline = section(previous, "Unreleased")
        if baseline is None:
            return ""
        old = set(baseline)
        changes = [item for item in section(current, "Unreleased") or [] if item not in old]
    unique = list(dict.fromkeys(item for item in changes if item))
    return "\n".join(
        "• " + shorten(item, width=MAX_LENGTH, placeholder="…") for item in unique[:MAX_CHANGES]
    )


if __name__ == "__main__":
    print(update_notes(sys.argv[1], Path("CHANGELOG.md").read_text(encoding="utf-8"),
                       Path(sys.argv[2]).read_text(encoding="utf-8")))
