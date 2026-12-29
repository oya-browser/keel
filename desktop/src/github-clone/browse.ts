// What the repository picker shows: which repositories pass the filters, and their owners in order. Pure, so it is tested without a page.
import type { Repo } from "./model";

export type Visibility = "all" | "public" | "private";
/** Empty text, owner or language means "any". */
export interface Filters { text: string; owner: string; visibility: Visibility; language: string }
export const NO_FILTERS: Filters = { text: "", owner: "", visibility: "all", language: "" };
export const filtering = (f: Filters): boolean => !!(f.text.trim() || f.owner || f.language || f.visibility !== "all");

/** The account or organisation a repository belongs to: the part of its full name before the slash. */
export const ownerOf = (repo: Repo): string => repo.full_name.split("/")[0];

/** Every filter must pass. The text is looked for in the name, the owner and the description. */
export function matches(repo: Repo, { text, owner, visibility, language }: Filters): boolean {
  const wanted = text.trim().toLowerCase();
  if (owner && ownerOf(repo) !== owner) return false;
  if (visibility !== "all" && repo.private !== (visibility === "private")) return false;
  if (language && repo.language !== language) return false;
  return !wanted || `${repo.full_name} ${repo.description ?? ""}`.toLowerCase().includes(wanted);
}

export interface Group { owner: string; repos: Repo[] }
/** Owners in the order they first appear. The daemon sends the most recently updated first, so the owner
 *  somebody last worked in leads, and repositories keep that order inside their group. */
export function groupByOwner(repos: Repo[]): Group[] {
  const groups = new Map<string, Repo[]>();
  for (const repo of repos) groups.set(ownerOf(repo), [...(groups.get(ownerOf(repo)) ?? []), repo]);
  return [...groups].map(([owner, list]) => ({ owner, repos: list }));
}

/** The languages present, most common first, for the language filter. */
export function languages(repos: Repo[]): string[] {
  const counts = new Map<string, number>();
  for (const { language } of repos) if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([language]) => language);
}
