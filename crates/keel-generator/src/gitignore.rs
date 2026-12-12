//! The `.gitignore` every new project starts with: one baseline, and each template's own lines
//! after it.
//!
//! It used to be one file per scaffold, written for that scaffold's stack, and the Empty project
//! got the Cloudflare app's — `.next/`, `.wrangler/` — while no template ignored a log file, an
//! editor's folder or a Python virtualenv. A project starts empty and becomes whatever the agent
//! builds, so what no project wants in git is decided once, here.

/// What no project wants in git, whatever it ends up built with. Secrets first, so the rule that
/// matters most is the one a person reads first; `!.env.example` after `.env.*`, because git
/// applies the last match. Conservative on purpose: `build/` and `target/` are not here, since in
/// some projects those folders are source.
const BASELINE: &str = "\
# Secrets. Commit `.env.example`, never real values.
.env
.env.*
!.env.example

# Repository-supplied agent config, quarantined by Oya Factory (`keel trust`).
.keel/quarantine/

# This machine's own agent settings, plugins among them: never shared.
.claude/settings.local.json

# Dependencies, build output and coverage
node_modules/
dist/
coverage/
__pycache__/
*.py[cod]
.venv/
venv/

# Logs
*.log
npm-debug.log*
yarn-error.log*
pnpm-debug.log*

# Editors and operating systems
.vscode/
.idea/
*.swp
.DS_Store
Thumbs.db
";

/// The baseline, followed by a template's own lines under its name. `extra` empty means the
/// baseline alone, which is what an Empty project gets.
pub fn with(template: &str, extra: &str) -> String {
    if extra.trim().is_empty() {
        return BASELINE.to_string();
    }
    format!("{BASELINE}\n# {template}\n{}\n", extra.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The baseline alone carries the secrets rule, with the example file still committed.
    #[test]
    fn the_baseline_ignores_secrets_but_keeps_the_example() {
        let ignore = with("Empty", "");
        let env = ignore.find("\n.env.*").unwrap();
        let example = ignore.find("!.env.example").unwrap();
        assert!(example > env, "git applies the last match");
        for line in [
            "*.log",
            ".vscode/",
            "__pycache__/",
            ".venv/",
            "Thumbs.db",
            ".keel/quarantine/",
        ] {
            assert!(ignore.lines().any(|l| l == line), "{line} missing");
        }
    }

    /// A template's lines come after the baseline, under its name.
    #[test]
    fn a_templates_lines_follow_the_baseline() {
        let ignore = with("Cloudflare app", ".wrangler/\n");
        assert!(ignore.starts_with(BASELINE));
        assert!(ignore.ends_with("# Cloudflare app\n.wrangler/\n"));
    }
}
