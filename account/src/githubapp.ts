// The Oya Factory GitHub App: what this service asks GitHub about a team's repositories, and the
// "Oya Factory" check it posts on a pull request's head commit. Everything it reads is read with
// the App's own key, so nothing a caller says about a repository or a pull request is trusted.
import { ASK_MS, MS, type Env } from "./env";
import { hmac, same } from "./crypto";

const API = "https://api.github.com";
/** GitHub takes an App token for at most ten minutes, and its clock may run a little ahead. */
const JWT_SECONDS = 540;
const SKEW_SECONDS = 60;
/** The name the check is required by, in each repository's branch protection. */
export const CHECK = "Oya Factory";
/** One page of an installation's repositories: a team works on a handful, not hundreds. */
const PAGE = 100;

export const configured = (env: Env) => !!(env.GITHUB_APP_ID && env.GITHUB_APP_KEY && env.GITHUB_WEBHOOK_SECRET && env.GITHUB_APP_SLUG);

const base64url = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const text64 = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** DER length bytes. */
const derLength = (n: number) => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff]);

/** GitHub hands out PKCS#1 keys ("BEGIN RSA PRIVATE KEY"); WebCrypto takes PKCS#8, which is the
 *  same key wrapped with its algorithm. Either form is accepted. */
export function pkcs8(pem: string): Uint8Array {
  const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  if (!pem.includes("RSA PRIVATE KEY")) return der;
  const algorithm = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octets = [0x04, ...derLength(der.length), ...der];
  const body = [0x02, 0x01, 0x00, ...algorithm, ...octets];
  return Uint8Array.from([0x30, ...derLength(body.length), ...body]);
}

/** The App's own token: good for asking about its installations, nothing in a repository. */
async function appToken(env: Env): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", pkcs8(env.GITHUB_APP_KEY!), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / MS);
  const signing = `${text64({ alg: "RS256", typ: "JWT" })}.${text64({ iss: env.GITHUB_APP_ID, iat: now - SKEW_SECONDS, exp: now + JWT_SECONDS })}`;
  return `${signing}.${base64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signing)))}`;
}

async function ask<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const answer = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "oya-factory-account", "x-github-api-version": "2022-11-28", ...(init.body ? { "content-type": "application/json" } : {}) },
    signal: AbortSignal.timeout(ASK_MS),
  });
  if (!answer.ok) throw new Error(`GitHub: ${answer.status} ${path.split("?")[0]}`);
  return (await answer.json()) as T;
}

/** A token for one installation: what reads its repositories and posts its checks. */
async function installationToken(env: Env, installation: number): Promise<string> {
  const { token } = await ask<{ token: string }>(await appToken(env), `/app/installations/${installation}/access_tokens`, { method: "POST" });
  return token;
}

export interface Installation {
  id: number;
  account: { id: number; login: string; type: string };
}

export const installation = async (env: Env, id: number) => ask<Installation>(await appToken(env), `/app/installations/${id}`);

export interface Repo {
  id: number;
  full_name: string;
}

/** The repositories the admin gave the installation. */
export async function repositories(env: Env, installation: number): Promise<Repo[]> {
  const { repositories } = await ask<{ repositories: Repo[] }>(await installationToken(env, installation), `/installation/repositories?per_page=${PAGE}`);
  return repositories.map(({ id, full_name }) => ({ id, full_name }));
}

/** A GitHub user by login, as the installation sees them: their numeric id is what an invite is
 *  for. Nothing when GitHub has no such user; it throws when GitHub didn't answer. */
export async function user(env: Env, installation: number, login: string): Promise<{ id: number; login: string } | undefined> {
  return ask<{ id: number; login: string }>(await installationToken(env, installation), `/users/${encodeURIComponent(login)}`).catch((e: Error) => {
    if (e.message.startsWith("GitHub: 404")) return undefined;
    throw e;
  });
}

export interface Pull {
  user: { id: number };
  head: { sha: string };
  base: { repo: Repo };
}

export const pull = async (env: Env, installation: number, repo: string, number: number) =>
  ask<Pull>(await installationToken(env, installation), `/repos/${repo}/pulls/${number}`);

/** Post the "Oya Factory" check on one commit. The latest run of a name is the one GitHub shows. */
export async function check(env: Env, installation: number, repo: string, sha: string, passed: boolean): Promise<void> {
  const output = passed
    ? { title: "Pushed through Oya Factory", summary: "This commit was pushed by Oya Factory for a member of the team." }
    : {
        title: "Not pushed through Oya Factory",
        summary:
          "This repository takes changes made in Oya Factory only, and this commit wasn't pushed by it.\n\n" +
          "Need Oya Factory? [Download for macOS](https://github.com/oya-browser/keel-releases/releases/latest/download/OyaFactory.dmg), " +
          "[download for Windows](https://github.com/oya-browser/keel-releases/releases/latest/download/OyaFactory-setup.exe), " +
          "or [follow the Linux installation guide](https://oyafactory.com/linux/).\n\n" +
          "To fix it: open the branch in Oya Factory and push from there (Create pull request, or Push on an open one). " +
          "Not on the team yet? Ask the admin for an invitation, then in Oya Factory open Settings › Teams and enter the code.",
      };
  await ask(await installationToken(env, installation), `/repos/${repo}/check-runs`, {
    method: "POST",
    body: JSON.stringify({ name: CHECK, head_sha: sha, status: "completed", conclusion: passed ? "success" : "failure", output }),
  });
}

/** Whether a webhook body was signed with the App's webhook secret. */
export async function signed(env: Env, raw: string, header: string): Promise<boolean> {
  if (!env.GITHUB_WEBHOOK_SECRET || !header.startsWith("sha256=")) return false;
  return same(header.slice("sha256=".length), await hmac(env.GITHUB_WEBHOOK_SECRET, raw));
}
