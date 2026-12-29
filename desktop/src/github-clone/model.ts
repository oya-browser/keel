// The picker and the URL form share the same narrow checkout contract.
import { MissingGit } from "../tools";
import { HttpError } from "../api";
import { MAX_OWNER, MAX_REPOSITORY } from "./constants";

/** The picker supplies metadata for display. Only a checked URL and leaf name go to Git. */
export interface Repo {
  full_name: string;
  name: string;
  private: boolean;
  description?: string | null;
  clone_url: string;
  updated_at?: string | null;
  language?: string | null;
}

/** Local tools are independent of permission to list a GitHub account's repositories. */
export interface Tools { git: boolean; gh: boolean; platform: string }

const DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const REMOTE = /^https:\/\/(?:www\.)?github\.com\/([a-z0-9-]+)\/([a-z0-9._-]+)\/?$/i;

/** Check raw segments before URL normalization can discard a credential, dot segment or separator. */
export function repository(raw: string, expected?: string) {
  const match = REMOTE.exec(raw.trim());
  if (!match) return;
  const [, owner, repo] = match;
  if (owner.length > MAX_OWNER || owner.startsWith("-") || owner.endsWith("-")) return;
  const name = repo.replace(/\.git$/, "");
  if (!name || name.length > MAX_REPOSITORY || name.endsWith(".") || /^\.git$/i.test(name) || DEVICE.test(name)) return;
  if (expected !== undefined && name !== expected) return;
  return { name, clone_url: `https://github.com/${owner}/${name}.git` };
}

const problems = {
  invalid: "Use a GitHub repository URL like https://github.com/owner/repo.",
  exists: "Folder already exists. Change location.",
  location: "Choose a location where you can create a project folder.",
  denied: "Check the repository URL and your access.",
  offline: "Couldn’t reach GitHub. Check your connection and try again.",
  partial: "Cloning stopped. Check the files in the destination or change location before trying again.",
  failed: "Couldn’t clone this repository. Check the URL and try again.",
  "missing-git": "Couldn’t install Git. Check your connection and try again.",
} as const;

/** Unknown replies may contain paths or credentials. Never render them as a diagnostic. */
export function cloneProblem(error: unknown): keyof typeof problems {
  if (error instanceof MissingGit) return "missing-git";
  return error instanceof HttpError && Object.hasOwn(problems, error.message)
    ? error.message as keyof typeof problems : "failed";
}

export { problems };

/** Only an explicit sign-in response means the picker needs another login. */
export function pickerProblem(error: unknown) {
  if (error instanceof HttpError && error.message === "sign-in") return "sign-in";
  if (error instanceof HttpError && error.message === "denied") return "denied";
  return "offline";
}
