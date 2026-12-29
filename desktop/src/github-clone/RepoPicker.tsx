// The account's repositories, grouped by owner with filters. Everything is drawn from the list already in hand.
import { useState, type KeyboardEvent } from "react";
import { Empty } from "../ui/kit";
import { Icon } from "../ui/icons";
import { ago } from "../when";
import { filtering, groupByOwner, languages, matches, NO_FILTERS, type Filters, type Group, type Visibility } from "./browse";
import { PICKER_CAP } from "./constants";
import type { Repo } from "./model";
import type { Checkout } from "./use-checkout";

const VISIBILITY: Visibility[] = ["all", "public", "private"];
const label = (word: string) => word[0].toUpperCase() + word.slice(1);

function RepoToolbar({ repos, filters, set }: { repos: Repo[]; filters: Filters; set: (next: Filters) => void }) {
  const owners = groupByOwner(repos);
  return <div className="repo-toolbar">
    <label className="repo-search"><Icon name="search" size={15} />
      <input type="search" value={filters.text} placeholder="Search repositories" aria-label="Search repositories" onChange={(e) => set({ ...filters, text: e.target.value })} />
    </label>
    <select aria-label="Owner" value={filters.owner} onChange={(e) => set({ ...filters, owner: e.target.value })}>
      <option value="">All owners</option>
      {owners.map((g) => <option key={g.owner} value={g.owner}>{g.owner} ({g.repos.length})</option>)}
    </select>
    <select aria-label="Language" value={filters.language} onChange={(e) => set({ ...filters, language: e.target.value })}>
      <option value="">All languages</option>
      {languages(repos).map((language) => <option key={language}>{language}</option>)}
    </select>
    <div className="segmented" role="group" aria-label="Visibility">
      {VISIBILITY.map((value) => <button key={value} type="button" aria-pressed={filters.visibility === value} onClick={() => set({ ...filters, visibility: value })}>{label(value)}</button>)}
    </div>
  </div>;
}

function RepoRow({ repo, state: s }: { repo: Repo; state: Checkout }) {
  const cloning = s.busy === repo.clone_url, facts = [repo.language, ago(repo.updated_at)].filter(Boolean).join(" · ");
  return <button type="button" className="repo-row" aria-label={`Clone ${repo.full_name} and open`} aria-busy={cloning}
    disabled={s.disabled} aria-disabled={!s.parent} onClick={() => { if (s.parent) s.submit(repo); }}>
    <span className="repo-tile"><Icon name={repo.private ? "lock" : "repo"} size={15} /></span>
    <span className="repo-text">
      <span className="repo-line"><span className="repo-name">{repo.name}</span>{repo.private && <span className="repo-badge">Private</span>}</span>
      {repo.description && <span className="repo-about">{repo.description}</span>}
    </span>
    <span className="repo-fact">{cloning ? "Cloning…" : facts}</span>
    {s.parent && !cloning && <span className="repo-go">Clone <Icon name="arrow-right" size={13} /></span>}
  </button>;
}

function RepoGroup({ group, total, open, toggle, state }: { group: Group; total: number; open: boolean; toggle: () => void; state: Checkout }) {
  return <section>
    <button type="button" className="repo-owner" aria-expanded={open} onClick={toggle}>
      <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
      <span className="repo-avatar" aria-hidden="true">{group.owner[0].toUpperCase()}</span>
      <span className="repo-owner-name">{group.owner}</span>
      <span className="repo-count">{group.repos.length === total ? total : `${group.repos.length} of ${total}`}</span>
    </button>
    {open && group.repos.map((repo) => <RepoRow key={repo.full_name} repo={repo} state={state} />)}
  </section>;
}

/** ↑ and ↓ walk the owners and repositories, so a long list is not three hundred presses of Tab. */
function walk(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], at = stops.indexOf(document.activeElement as HTMLButtonElement);
  const next = stops[at + (event.key === "ArrowDown" ? 1 : -1)]; if (!next) return;
  event.preventDefault(); next.focus();
}

/** The picker: one card holding the filters and a group per owner, and under it what a click does. */
export function RepoPicker({ repos, state: s }: { repos: Repo[]; state: Checkout }) {
  const [filters, setFilters] = useState(NO_FILTERS), [closed, setClosed] = useState<string[]>([]);
  if (!repos.length) return <Empty title="No repositories found for this account." action={<button type="button" disabled={s.disabled} onClick={s.retry}>Refresh</button>} />;
  const on = filtering(filters), groups = groupByOwner(repos.filter((repo) => matches(repo, filters)));
  const totals = new Map(groupByOwner(repos).map((g) => [g.owner, g.repos.length]));
  const toggle = (owner: string) => setClosed((now) => now.includes(owner) ? now.filter((other) => other !== owner) : [...now, owner]);
  return <>
    <div className="repo-card">
      <RepoToolbar repos={repos} filters={filters} set={setFilters} />
      {!groups.length && <Empty title="No repositories match these filters." action={<button type="button" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>} />}
      <div className="repos" onKeyDown={walk}>
        {/* A filter opens every group that has a match: a result hidden in a closed group reads as no result. */}
        {groups.map((group) => <RepoGroup key={group.owner} group={group} total={totals.get(group.owner) ?? 0} open={on || !closed.includes(group.owner)} toggle={() => toggle(group.owner)} state={s} />)}
      </div>
    </div>
    <p className="repo-help">
      {s.parent ? "Choose a repository to clone it into the location above and open it." : "Choose a location above to clone a repository."}
      {on && <> <button type="button" className="link" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button></>}
      {repos.length >= PICKER_CAP && <> Showing your {PICKER_CAP} most recently updated repositories. Paste a URL above for any other.</>}
    </p>
  </>;
}
