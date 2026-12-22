import { get, type Endpoint } from "./api";

/// What the daemon's automatic setup is doing or last did for a project (`GET /api/setup`,
/// then `setup.changed`). In a trusted project this, not a window's own run, is what the chip
/// shows: two windows see one result, and a relaunch keeps it.
export interface SetupRecord {
  root: string;
  phase: "idle" | "running" | "waiting" | "done" | "failed";
  trigger: "open" | "click";
  step?: string | null;
  /// `turn`, `terminal`, `keel`, a git operation's name, or `you` (paths with your uncommitted edits).
  waiting?: { on: string; who?: string | null; paths: string[] } | null;
  team?: { kind: "added" | "updated"; files: string[]; kept: string[]; yours: string[]; commit?: string | null; note?: string | null } | null;
  plugins: { name: string; commit?: string | null; error?: string | null }[];
  error?: string | null;
  at: number;
}

/// Fired after a skill or plugin is added or removed — by a click, or by the automatic setup —
/// so every reader of "what this project has" reads again. The sidebar's Recommended count read
/// once at open and went on counting the plugins setup had installed since: 8 beside a dialog of 2.
export const SKILLS_CHANGED = "keel:skills-changed";

export const readSetupRecord = (ep: Endpoint) => get<SetupRecord>(ep, "/api/setup");

/// Whether the record carries anything a person would want to see: a run, a wait, a result.
export const recordShown = (r?: SetupRecord): r is SetupRecord => !!r && r.phase !== "idle";

/// What the chip says, in what colour, and what a screen reader hears. A trusted project reads
/// the daemon's record; an untrusted one, or a daemon with no record, reads today's warnings.
/// The chip's icon says which kind of thing it is: only something that needs the person gets the
/// alarm. News ("Team updated"), progress and a to-do list each look like what they are.
export type ChipIcon = "octagon" | "check-circle" | "circle-dashed" | "list";
interface Chip { label: string; color: string; aria: string; icon: ChipIcon }

export function chipState(record: SetupRecord | undefined, warnings: Warning[] | undefined, trusted: boolean, running: boolean): Chip {
  const count = warnings?.length ?? 0;
  const critical = !!warnings?.some((w) => w.severity === "critical");
  const auto = trusted && recordShown(record) ? automaticChip(record, critical) : undefined;
  if (auto) return auto;
  const onlyUpdate = count === 1 && warnings![0].id === "team/update";
  const reviewOnly = count > 0 && warnings!.every((w) => /^security\/untrusted-agent-config$/.test(w.id));
  const label = running ? "Setting up…" : onlyUpdate ? "Team update" : count ? `${count} ${reviewOnly ? "to review" : "to set up"}` : "Setup result";
  const icon: ChipIcon = critical ? "octagon" : running ? "circle-dashed" : count ? "list" : "check-circle";
  return { label, color: critical ? "var(--del)" : onlyUpdate ? "var(--dim)" : "var(--warn)", aria: `${count} setup warnings`, icon };
}

/// The automatic run's own states; a failure falls through to the warnings, which name it.
function automaticChip(record: SetupRecord, critical: boolean): Chip | undefined {
  const quiet = critical ? "var(--del)" : "var(--dim)", alarm = critical ? "octagon" : undefined;
  if (record.phase === "running") return { label: "Setting up…", color: quiet, aria: "Setup: running", icon: alarm ?? "circle-dashed" };
  if (record.phase === "waiting" && record.waiting?.on === "you") {
    const n = record.waiting.paths.length || 1;
    return { label: `${n} waiting on you`, color: critical ? "var(--del)" : "var(--warn)", aria: `Setup: ${n} item${n === 1 ? "" : "s"} waiting on you`, icon: "octagon" };
  }
  if (record.phase === "waiting") {
    const on = record.waiting?.on;
    const after = on === "turn" || on === "terminal" || on === "keel" ? "this turn" : `the ${on ?? "merge"}`;
    return { label: `Setup · after ${after}`, color: quiet, aria: `Setup: waiting for ${after}`, icon: alarm ?? "circle-dashed" };
  }
  if (record.phase === "failed") return { label: "Setup failed", color: critical ? "var(--del)" : "var(--warn)", aria: "Setup: failed", icon: "octagon" };
  if (record.phase !== "done") return undefined;
  const commits = [record.team?.commit, ...record.plugins.map((p) => p.commit)].filter(Boolean).length;
  return { label: record.team?.kind === "updated" ? "Team updated" : "Set up", color: quiet, aria: `Setup: done, ${commits} commit${commits === 1 ? "" : "s"}`, icon: alarm ?? "check-circle" };
}

/// The result block's lines: what Keel did, and the commit each part landed in.
export function resultLines(record: SetupRecord): string[] {
  const out: string[] = [];
  const t = record.team;
  if (t && (t.files.length || t.commit)) {
    const head = t.kind === "updated" ? `Team updated · ${t.files.length} file${t.files.length === 1 ? "" : "s"}` : `Team added · ${t.files.length} file${t.files.length === 1 ? "" : "s"}`;
    out.push(`${head}${t.commit ? ` · commit ${t.commit}` : t.note ? ` · ${t.note}` : ""}${t.kept.length ? ` · kept ${t.kept.length} you changed` : ""}`);
  }
  for (const p of record.plugins) if (!p.error) out.push(`Plugin ${p.name} installed${p.commit ? ` · commit ${p.commit}` : ""}`);
  return out;
}

/// Something about how this project is set up for an agent that is missing or not right: the CLI
/// not installed or logged in, a suggested plugin not installed, no instructions, no reviewers, a
/// repository config Keel had to quarantine. Each says what to do about it.
export interface Warning {
  id: string;
  severity: "critical" | "high" | "medium";
  title: string;
  detail: string;
  /// Where the fix is: Settings (log in, install), Extensions (plugins), Readiness (the rest).
  fix: "settings" | "extensions" | "readiness";
  /// For a suggested plugin: where it installs from.
  marketplace?: string;
  /// For a scanner finding: the scanner's own recipe, which is what the check looks for. The
  /// detail says what is wrong; an agent handed only that may fix it without satisfying the check.
  recipe?: string;
  path?: string;
}

/// Where a warning lives, which is where its fix lands: this folder (its files, its plugins). The popover's third group, this session, is not a property of
/// the warning but of what was handed to a lane — see `handed` in the store.
export const scope = (_: Warning): "global" | "folder" => "folder";

interface Finding {
  id: string;
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  detail: string;
  path?: string | null;
  fix?: { description: string };
}


/// Read every source once, in parallel. A source that fails says so as a warning of its own
/// rather than vanishing: a list that is silently short reads as "all fine".
/// How many findings the Readiness tab has open, and whether any is critical: the tab's badge.
export interface Readiness {
  open: number;
  critical: boolean;
}

///
/// Only a check that could not run is a warning. A missing or signed-out agent is not one: Start
/// and the first message install it and sign it in, and a badge read once at open went on saying
/// "Blocks lanes" after that. Suggestions live in Extensions and Readiness.
export async function readSetup(ep: Endpoint): Promise<{ warnings: Warning[]; readiness?: Readiness }> {
  const [state] = await Promise.allSettled([get<{ scan: { findings: Finding[]; ignored: string[] } }>(ep, "/api/state")]);
  const out: Warning[] = [];
  let readiness: Readiness | undefined;
  if (state.status === "fulfilled") {
    const ignored = new Set(state.value.scan.ignored);
    const open = state.value.scan.findings.filter((f) => !ignored.has(f.id));
    readiness = { open: open.length, critical: open.some((f) => f.severity === "critical") };
  } else out.push(unread("scan", "the project's configuration", state.reason));
  return { warnings: out, readiness };
}

const unread = (id: string, what: string, why: unknown): Warning => ({
  id: `keel/unread-${id}`,
  severity: "medium",
  title: `Could not check ${what}`,
  detail: why instanceof Error ? why.message : String(why),
  fix: "settings",
});
