//! The gate for OpenCode 2, which reads plugins as folders and knows none of version 1's hooks.
//!
//! Measured on 2.6.6 with a model that asks for each kind of tool: version 1's plugin file is
//! skipped with a warning and every command runs. This one is asked before every tool, in the
//! turn's own session and in its subagents'. Under it sits a rule that asks about everything, so
//! an OpenCode that stops loading the plugin runs nothing instead of everything.
//!
//! The last matching rule wins, so alone ours would turn the person's own "deny" into a question
//! the plugin then answers yes. So the plugin reads the rules without ours, with OpenCode's own
//! matching, keeps their denies, and asks where they ask.

use serde_json::{Value, json};

/// The rule Keel adds after everyone else's. `**` matches what `*` does and is written by nobody
/// else, which is how the plugin tells this rule from the person's own.
fn ask_everything() -> Value {
    json!({ "action": "*", "resource": "*******", "effect": "ask" })
}

/// OpenCode's own agents and Keel's team subagents. An agent's rules come after the general
/// ones, so each needs the rule again. shortcut: an agent the person made, with an allow of its
/// own, is refused nothing if the plugin did not load; `gated` stops the turn after its first
/// call.
const AGENTS: &[&str] = &[
    "build",
    "plan",
    "general",
    "explore",
    "pm",
    "designer",
    "principal",
    "qa",
    "oya-browser",
    "reviewer",
    "security",
    "reliability",
];

pub(super) const PACKAGE: &str =
    r#"{ "name": "keel-gate", "version": "1.0.0", "type": "module", "main": "index.js" }"#;

pub(super) const PLUGIN: &str = r#"// Keel's approval gate for OpenCode 2. Written by Keel on every turn; edits are overwritten.
import { spawn } from "node:child_process";
const env = process.env;
const UNDECIDED = "Keel could not decide this call, so it was refused without asking the person. Do not retry it or work around it with another tool. Stop and say which call was refused.";
const FILES = ["read", "edit", "external_directory"];
// As OpenCode matches: separators alike, a trailing " *" may match nothing, files in any case.
const glob = (pattern, text, flags = "s") => {
  const body = pattern.replaceAll("\\", "/").replace(/[.+^${}()|[\]]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/ \.\*$/, "( .*)?");
  return new RegExp("^" + body + "$", flags).test(text.replaceAll("\\", "/"));
};
const ours = (r) => r.action === "*" && r.resource === "*******" && r.effect === "ask";

function hook(call) {
  return new Promise((done) => {
    let text = "";
    const p = spawn(env.KEEL_OC_EXE, ["opencode-hook"], { cwd: env.KEEL_OC_CWD, stdio: ["pipe", "pipe", "ignore"] });
    p.on("error", () => done(null));
    p.stdin.on("error", () => {});
    p.stdout.on("data", (d) => (text += d));
    p.on("close", () => { try { done(JSON.parse(text)); } catch { done(null); } });
    p.stdin.end(JSON.stringify(call));
  });
}

export default {
  id: "keel.gate",
  async setup(ctx) {
    const asked = new Set();
    // What everyone but Keel says about an action: the last rule that matches.
    const theirs = async (agent, action, resources) => {
      const listed = await ctx.agent.list();
      const agents = Array.isArray(listed) ? listed : Object.values(listed?.data ?? listed ?? {});
      const rules = agents.find((a) => (a.id ?? a.name) === agent)?.permissions;
      if (!Array.isArray(rules)) throw new Error("no rules");
      const others = rules.filter((r) => !ours(r));
      const flags = FILES.includes(action) ? "si" : "s";
      const effects = resources.map((at) => others.findLast((r) => glob(r.action, action) && glob(r.resource, at, flags))?.effect);
      return effects.includes("deny") ? "deny" : effects.includes("ask") ? "ask" : "allow";
    };
    const decide = async (call) => {
      const said = await hook(call);
      if (said?.decision !== "allow") throw new Error(said?.reason || UNDECIDED);
    };
    const calls = new Map();
    await ctx.tool.hook("execute.before", async (e) => {
      const options = e.info?.options ?? {};
      const call = { tool: e.tool, callID: e.id, sessionID: e.sessionID, args: e.input, servers: options.namespace ? [options.namespace] : [], asked: false };
      const at = e.input?.command ?? e.input?.path ?? e.input?.url ?? "*";
      let rule = "deny";
      try { rule = await theirs(e.agent, options.permission ?? e.tool, [String(at)]); } catch { throw new Error(UNDECIDED); }
      call.asked = rule === "ask";
      const key = e.sessionID + ":" + e.id;
      // A model can use an id twice; the second call has not been asked about.
      asked.delete(key);
      if (call.asked) asked.add(key);
      calls.set(key, call);
      await decide(call);
    });
    await ctx.permission.hook("evaluate", async (e) => {
      if (e.effect !== "ask") return;
      const key = e.sessionID + ":" + e.source?.id;
      try {
        const rule = await theirs(e.agent, e.action, e.resources?.length ? e.resources : ["*"]);
        // A rule only these exact resources match: the person has not been asked for it yet.
        if (rule === "ask" && !asked.has(key)) {
          const call = calls.get(key);
          if (!call) throw new Error(UNDECIDED);
          asked.add(key);
          await decide({ ...call, asked: true });
        }
        e.effect = rule === "deny" ? "deny" : "allow";
      } catch {
        e.effect = "deny";
      }
    });
  },
};
"#;

/// After every place that asks about everything, because the last rule wins.
fn no_scripts() -> Value {
    json!({ "action": "execute", "resource": "*", "effect": "deny" })
}

/// What this run is told on top of the person's own config. `execute` runs tools from inside a
/// script; without it each is called, and asked about, by its own name.
pub(super) fn config(plugin: &str, url: &str, wait_ms: u64) -> Value {
    json!({
        "plugins": [plugin],
        "agents": AGENTS.iter()
            .map(|a| (a.to_string(), json!({ "permissions": [ask_everything(), no_scripts()] })))
            .collect::<serde_json::Map<_, _>>(),
        "permissions": [
            ask_everything(),
            no_scripts(),
        ],
        "mcp": {
            // A question asked through `ask_user` waits for the person.
            "timeout": { "execution": wait_ms },
            "servers": { crate::askmcp::SERVER: { "type": "remote", "url": url, "enabled": true } },
        },
    })
}

/// Tools that start work outside the turn that asked, where nobody could see or stop it, or that
/// write a file under a name no approval card shows.
const OUTSIDE_THE_TURN: &[&str] = &[
    "automation_",
    "opencode_session_",
    "opencode_worktree_",
    "generate_",
];

pub(super) const OUTSIDE: &str = "Oya Factory does not let OpenCode start other sessions, \
    schedules or worktrees, or generate media files, because that work would run outside this \
    turn. Do it in this conversation instead, or tell the person what you wanted to start.";

/// Whether a tool's work would outlive or escape the turn.
pub(super) fn leaves_the_turn(tool: &str) -> bool {
    OUTSIDE_THE_TURN.iter().any(|p| tool.starts_with(p))
}
