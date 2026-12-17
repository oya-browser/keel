// The Changes tab: what git says the lane's checkout holds that its last commit does not, each
// file's diff, and the lane's recent commits. Read when the tab opens and when asked again.
import { useEffect, useState } from "preact/hooks";
import type { Controller, LaneInfo } from "./controller";
import { useSection } from "./section";
import { Icon, Spinner } from "./icons";

interface Change { path: string; status: string; label: string }
interface Status { is_repo: boolean; branch: string | null; changes: Change[] }
interface Commit { sha: string; subject: string; when: number }
interface DiffLine { kind: string; old: number | null; new: number | null; text: string }
interface Diff { path: string; hunks: { header: string; lines: DiffLine[] }[]; note?: string | null }

/** Commits listed under the changes. */
const COMMITS = 5;
/** The daemon cuts a diff at this many lines (`MAX_DIFF_LINES`); at the cut, the screen says so. */
const CUT_AT = 3000;
const SHORT_SHA = 7;
const MS = 1000;
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

/** A path of the lane's own checkout: `wt` names it when the lane has one of its own. */
export function scoped(path: string, lane: Pick<LaneInfo, "wt">, more: Record<string, string> = {}): string {
  const query = new URLSearchParams({ ...(lane.wt ? { wt: lane.wt } : {}), ...more }).toString();
  return query ? `${path}?${query}` : path;
}

/** "2h ago", from seconds since the epoch. */
export function ago(when: number, now = Date.now() / MS): string {
  const seconds = Math.max(0, now - when);
  if (seconds < MINUTE) return "just now";
  if (seconds < HOUR) return `${Math.floor(seconds / MINUTE)}m ago`;
  if (seconds < DAY) return `${Math.floor(seconds / HOUR)}h ago`;
  return `${Math.floor(seconds / DAY)}d ago`;
}

/** The one letter git's two-column status comes to, and the word for it. */
export function letter(status: string): { mark: string; kind: "add" | "del" | "mod" } {
  if (status === "??" || status.includes("A")) return { mark: "A", kind: "add" };
  if (status.includes("D")) return { mark: "D", kind: "del" };
  if (status.includes("R")) return { mark: "R", kind: "mod" };
  return { mark: "M", kind: "mod" };
}

const split = (path: string) => {
  const at = path.replace(/\/$/, "").lastIndexOf("/");
  return at < 0 ? { name: path, dir: "" } : { name: path.slice(at + 1), dir: path.slice(0, at) };
};

/** How many lines a diff adds and removes. */
function tally(diff: Diff): { adds: number; dels: number; lines: number } {
  let adds = 0, dels = 0, lines = 0;
  for (const hunk of diff.hunks) for (const line of hunk.lines) (lines++, line.kind === "add" ? adds++ : line.kind === "del" ? dels++ : 0);
  return { adds, dels, lines };
}

/** A diff's hunks: one scroller both ways, so lines never wrap and the page never widens. */
function Hunks({ diff }: { diff: Diff }) {
  return (
    <>
      {diff.note && <p class="dim pad">{diff.note}</p>}
      {diff.hunks.length === 0 && !diff.note && <p class="dim pad">Binary file. Nothing to show.</p>}
      {diff.hunks.map((hunk, h) => (
        <div key={h} class="hunk">
          <p class="hunk-head">{hunk.header}</p>
          <pre class="diff-lines">{hunk.lines.map((line, i) => <span key={i} class={`dl ${line.kind}`}><i>{line.new ?? ""}</i><b>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</b>{line.text}{"\n"}</span>)}</pre>
        </div>
      ))}
      {tally(diff).lines >= CUT_AT && <p class="dim pad">Showing the first 3,000 lines. The rest is on the computer.</p>}
    </>
  );
}

/** What one commit changed: its files, each with its counts, opening to its diff in place. */
function CommitView({ app, lane, commit, back }: { app: Controller; lane: LaneInfo; commit: Commit; back(): void }) {
  const { result: files, retry } = useSection<Diff[]>(app, scoped("/api/git/commit/diff", lane, { sha: commit.sha }));
  const [open, setOpen] = useState<string>();
  return (
    <div class="pane diff-pane">
      <div class="sub-bar">
        <button class="sub-back" onClick={back}><Icon name="back" size={20} />Changes</button>
        <span class="sub-title mono">{commit.sha.slice(0, SHORT_SHA)}</span>
      </div>
      <div class="diff-scroll">
        <div class="commit-head">
          <p class="commit-subject">{commit.subject}</p>
          <p class="row-sub mono">{ago(commit.when)}{Array.isArray(files) ? ` · ${files.length} ${files.length === 1 ? "file" : "files"}` : ""}</p>
        </div>
        {!files && <p class="connecting pad" role="status"><Spinner />Reading the commit…</p>}
        {files === "failed" && <p class="failure pad" role="alert">Couldn’t read this commit. <button class="link" onClick={retry}>Try again</button></p>}
        {Array.isArray(files) && files.length === 0 && <p class="dim pad">This commit changed no files.</p>}
        {Array.isArray(files) && files.map((diff) => {
          const { adds, dels } = tally(diff);
          const { name, dir } = split(diff.path);
          const shown = open === diff.path;
          return (
            <section key={diff.path} class="commit-file">
              <button class="row file" aria-expanded={shown} onClick={() => setOpen(shown ? undefined : diff.path)}>
                <span class="row-text">
                  <span class="row-title">{name}</span>
                  {dir && <span class="row-sub">{dir}</span>}
                </span>
                <span class="counts"><b class="add">+{adds}</b> <b class="del">−{dels}</b></span>
                <Icon class={`chevron${shown ? " open" : ""}`} name="forward" size={16} />
              </button>
              {shown && <Hunks diff={diff} />}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function FileDiff({ app, lane, path, back }: { app: Controller; lane: LaneInfo; path: string; back(): void }) {
  const { result: diff, retry } = useSection<Diff>(app, scoped("/api/git/diff", lane, { path }));
  const counted = typeof diff === "object" ? tally(diff) : undefined;
  return (
    <div class="pane diff-pane">
      <div class="sub-bar">
        <button class="sub-back" onClick={back}><Icon name="back" size={20} />Changes</button>
        <span class="sub-title">{split(path).name}</span>
        {counted && <span class="counts"><b class="add">+{counted.adds}</b> <b class="del">−{counted.dels}</b></span>}
      </div>
      {!diff && <p class="connecting pad" role="status"><Spinner />Reading the diff…</p>}
      {diff === "failed" && <p class="failure pad" role="alert">Couldn’t read this diff. <button class="link" onClick={retry}>Try again</button></p>}
      {typeof diff === "object" && <div class="diff-scroll"><Hunks diff={diff} /></div>}
    </div>
  );
}

/** `counted` is told how many files changed, for the tab's own label. `onBack` is handed what
 *  the lane's Back does here first: close an open diff, and say whether there was one. */
export function Changes({ app, lane, counted, onBack }: { app: Controller; lane: LaneInfo; counted(n: number): void; onBack?(close: () => boolean): void }) {
  const { result: status, retry } = useSection<Status>(app, scoped("/api/git/status", lane));
  const log = useSection<Commit[]>(app, scoped("/api/git/log", lane, { n: String(COMMITS) }));
  const commits = log.result;
  const [file, setFile] = useState<string>();
  const [commit, setCommit] = useState<Commit>();
  useEffect(() => {
    if (status && status !== "failed") counted(status.changes.length);
  }, [status]);
  useEffect(() => {
    onBack?.(() => {
      if (!file && !commit) return false;
      setFile(undefined);
      setCommit(undefined);
      return true;
    });
  }, [file, commit]);
  if (file) return <FileDiff app={app} lane={lane} path={file} back={() => setFile(undefined)} />;
  if (commit) return <CommitView app={app} lane={lane} commit={commit} back={() => setCommit(undefined)} />;
  if (!status) return <div class="pane"><p class="connecting pad" role="status"><Spinner />Reading changes…</p></div>;
  if (status === "failed") return <div class="pane"><p class="failure pad" role="alert">Couldn’t read changes. <button class="link" onClick={retry}>Try again</button></p></div>;
  const files = status.changes;
  return (
    <div class="pane changes">
      <p class="changes-sum">{files.length === 0 ? "No changes in this lane." : `${files.length} ${files.length === 1 ? "file" : "files"} changed`}{status.branch ? ` · ${status.branch}` : ""}</p>
      {!lane.wt && <p class="note">This lane shares the project’s working tree.</p>}
      {files.length > 0 && (
        <ul class="group">
          {files.map((change) => {
            const { mark, kind } = letter(change.status);
            const { name, dir } = split(change.path);
            return (
              <li key={change.path}>
                <button class="row file" onClick={() => setFile(change.path)}>
                  <span class={`tile status ${kind}`} aria-hidden="true">{mark}</span>
                  <span class="row-text">
                    <span class="row-title">{name}</span>
                    <span class="row-sub">{dir ? `${dir} · ${change.label}` : change.label}</span>
                  </span>
                  <Icon class="chevron" name="forward" size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!commits && <p class="connecting pad" role="status"><Spinner />Reading recent commits…</p>}
      {commits === "failed" && <p class="failure pad" role="alert">Couldn’t read recent commits. <button class="link" onClick={log.retry}>Try again</button></p>}
      {Array.isArray(commits) && commits.length > 0 && (
        <>
          <h2 class="section">Recent commits</h2>
          <ul class="group">
            {commits.map((made) => (
              <li key={made.sha}>
                <button class="row commit" onClick={() => setCommit(made)}>
                  <span class="row-text">
                    <span class="row-title">{made.subject}</span>
                    <span class="row-sub mono">{made.sha.slice(0, SHORT_SHA)} · {ago(made.when)}</span>
                  </span>
                  <Icon class="chevron" name="forward" size={16} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
