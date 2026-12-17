// The second screen: the projects open on the computer and the lanes in each, as inset grouped
// lists under a large title, each row a status tile, the lane's name and what it is doing.
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { SessionActions } from "./session-picker";
import { laneLink } from "./sessions";
import { ago } from "./changes";
import { closedBecause, laneState, readOnly, type Controller, type LaneInfo, type Project, type State } from "./controller";
import { Icon, Mark, OyaMark, Spinner, type IconName } from "./icons";

type LaneState = ReturnType<typeof laneState>;

/** The words for a lane's state: short for the lane's own title bar, longer under a row. */
export const STATE_WORD: Record<LaneState, string> = { needs: "Needs you", working: "Working", idle: "Idle" };
const STATE_LINE: Record<LaneState, string> = { needs: "Waiting for your answer", working: "Working…", idle: "Idle" };
const STATE_ICON: Record<LaneState, IconName> = { needs: "alert", working: "sparkle", idle: "check" };

/** The rounded square that says a lane's state at a glance. */
export function StateTile({ state }: { state: LaneState | "closed" }) {
  if (state === "working") return <span class="tile working"><Spinner size={18} /></span>;
  return <span class={`tile ${state}`}><Icon name={state === "closed" ? "laptop" : STATE_ICON[state]} size={18} /></span>;
}

/** The short tag a lane the phone cannot open carries; `closedBecause` says the whole reason. */
function tag(lane: LaneInfo): string {
  return readOnly(lane) && !(lane.isolated && !lane.wt) ? "Nothing to show yet" : "Not started · send its first message on your computer";
}

/** Under an open lane's title: what it is doing, and on a terminal lane at rest, that it is one. */
export function line(lane: LaneInfo, state: LaneState, now?: number): string {
  if (state !== "idle") return STATE_LINE[state];
  // At rest, how long ago it last moved says more than "idle" does.
  const rest = lane.at ? ago(lane.at, now) : "idle";
  if (!readOnly(lane)) return lane.at ? `Idle · ${rest}` : STATE_LINE.idle;
  return `${lane.interface === "terminal" ? "Terminal" : "Outside Oya Factory"} · ${rest}`;
}

function LaneRow({ project, lane }: { project: Project; lane: LaneInfo }) {
  const state = laneState(project, lane);
  const closed = closedBecause(lane);
  const title = lane.title || "Untitled";
  if (closed)
    return (
      <li>
        <div class={`lane-row closed${state === "needs" ? " needs" : ""}`} aria-disabled="true" aria-label={`${title}: ${closed}`}>
          <Mark mark={lane.mark} />
          <span class="row-text">
            <span class="row-title">{title}</span>
            <span class="row-sub">{state === "needs" ? "Waiting for your answer on the computer" : tag(lane)}</span>
            {lane.delivery && <span class="lane-delivery">{lane.delivery}</span>}
          </span>
        </div>
      </li>
    );
  return (
    <li>
      <a class={`lane-row ${state}`} href={laneLink(project.id, lane, state === "needs")}>
        <Mark mark={lane.mark} />
        <span class="row-text">
          <span class="row-title">{title}</span>
          <span class="row-sub">{line(lane, state)}</span>
          {lane.delivery && <span class="lane-delivery">{lane.delivery}</span>}
        </span>
        {/* A light for what is live; a chevron for a lane at rest, which says it opens. */}
        {state !== "idle" ? <span class={`pulse ${state}`} aria-hidden="true" /> : <Icon class="chevron" name="forward" size={16} />}
      </a>
    </li>
  );
}

const ORDER: Record<LaneState, number> = { needs: 0, working: 1, idle: 2 };

function ProjectGroup({ project, only, app }: { project: Project; only: boolean; app: Controller }) {
  // What is live first: lanes that need the person, then lanes that are working. Under a
  // hairline, the rest: lanes at rest, then lanes that live on the computer, listed quietly.
  const open = project.lanes.filter((l) => !closedBecause(l)).sort((a, b) => ORDER[laneState(project, a)] - ORDER[laneState(project, b)]);
  const live = open.filter((l) => laneState(project, l) !== "idle");
  const rest = only ? [] : [...open.filter((l) => laneState(project, l) === "idle"), ...project.lanes.filter((l) => closedBecause(l))];
  const shown = only ? live.filter((l) => laneState(project, l) === "needs") : live;
  if (only && shown.length === 0) return null;
  const row = (lane: LaneInfo) => <LaneRow key={lane.id} project={project} lane={lane} />;
  return (
    <section class="project">
      <div class="project-head"><h2>{project.name}</h2>{!only && <SessionActions project={project} app={app} />}</div>
      {!project.stale && shown.length === 0 && rest.length === 0 && <p class="empty dim">No lanes open in this project.</p>}
      {shown.length > 0 && <ul class="lanes">{shown.map(row)}</ul>}
      {shown.length > 0 && rest.length > 0 && <hr class="rest-rule" />}
      {rest.length > 0 && <ul class="lanes rest">{rest.map(row)}</ul>}
    </section>
  );
}

/** The most pressing state among a project's lanes: what puts it above the others. */
const urgency = (project: Project) => Math.min(ORDER.idle, ...project.lanes.map((lane) => ORDER[laneState(project, lane)]));

/** Projects with a lane that needs the person first, then those with one working, then the
 *  rest, each group in the computer's order: what is live is never below the fold. */
export const ranked = (projects: Project[]) => [...projects].sort((a, b) => urgency(a) - urgency(b));

/** How many lanes are in each state, over every project. */
function counts(projects: Project[]): Record<LaneState, number> {
  const count: Record<LaneState, number> = { needs: 0, working: 0, idle: 0 };
  for (const project of projects) for (const lane of project.lanes) count[laneState(project, lane)]++;
  return count;
}

/** The screen's title: the one thing to know. What needs the person, else what is working. */
export function headline(projects: Project[]): string {
  const count = counts(projects);
  if (count.needs) return `${count.needs} ${count.needs === 1 ? "needs" : "need"} you`;
  if (count.working) return `${count.working} working`;
  return count.idle ? "All quiet" : "No lanes open";
}

/** Under the title: the counts the title did not already say. "2 working · 3 idle" under
 *  "1 needs you"; nothing when the title said it all. */
export function summary(projects: Project[]): string {
  const count = counts(projects);
  const said: LaneState = count.needs ? "needs" : count.working ? "working" : "idle";
  const rest: [LaneState, string][] = [["needs", count.needs === 1 ? "needs you" : "need you"], ["working", "working"], ["idle", "idle"]];
  return rest.filter(([state]) => state !== said && count[state] > 0).map(([state, word]) => `${count[state]} ${word}`).join(" · ");
}

/** The oldest lane waiting on the person that the phone can open: where "Answer next" goes. */
function nextWaiting(projects: Project[]): string | undefined {
  for (const project of projects)
    for (const lane of project.lanes) if (laneState(project, lane) === "needs" && !closedBecause(lane)) return `#lane/${project.id}/${encodeURIComponent(lane.id)}`;
  return undefined;
}

/** `top` is said under the title (a connection that stopped); `notice` after the lanes (the
 *  app's offer of notifications), where it does not stand between the person and their lanes. */
export function HomeScreen({ app, state, top, notice, retry }: { app: Controller; state: State; top?: ComponentChildren; notice?: ComponentChildren; retry(): void }) {
  const { projects, name } = state;
  const away = state.status.kind === "reconnecting";
  const [only, setOnly] = useState(false);
  const waiting = projects ? counts(projects).needs : 0;
  const next = projects && nextWaiting(projects);
  return (
    <main class={`home${away ? " away" : ""}`}>
      <header class="home-head">
        <p class="brand"><OyaMark size={22} />Oya Factory</p>
        {away ? (
          <p class="eyebrow away" role="status"><span class="dot" />Reconnecting… <button class="link" onClick={retry}>Try now</button></p>
        ) : (
          <p class="eyebrow"><span class="dot" />{name}</p>
        )}
        <h1 tabIndex={-1}>{projects && projects.length > 0 ? headline(projects) : "Lanes"}</h1>
        {projects && projects.length > 0 && summary(projects) && <p class="summary">{summary(projects)}</p>}
        {top}
      </header>
      <div class="home-body">
        {state.refreshFailed && !away && <div class="read-error"><span role="status">Couldn’t refresh all lanes.</span><button class="link" onClick={retry}>Try again</button></div>}
        {!projects && !state.refreshFailed && state.status.kind !== "stopped" && <p class="connecting pad" role="status"><Spinner />Reading what’s open on {name}…</p>}
        {projects?.length === 0 && (
          <div class="empty">
            <h2>No projects are open on {name}.</h2>
            <p class="dim">Open one in Oya Factory and it appears here.</p>
          </div>
        )}
        {only && waiting === 0 && <p class="dim pad">Nothing is waiting on you.</p>}
        {projects && ranked(projects).map((project) => <ProjectGroup app={app} key={project.id} project={project} only={only} />)}
        {!only && notice}
      </div>
      {projects && projects.length > 0 && (
        <nav class="dock-bar glass" aria-label="Lanes">
          <div class="switch" role="tablist" aria-label="Show">
            <button role="tab" aria-selected={!only} onClick={() => setOnly(false)}>All</button>
            <button role="tab" aria-selected={only} onClick={() => setOnly(true)}>Needs you{waiting > 0 && <span class="count">{waiting}</span>}</button>
          </div>
          {next && !away && <a class="next" href={next}>Answer next</a>}
        </nav>
      )}
    </main>
  );
}
