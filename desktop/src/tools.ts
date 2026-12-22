// Installing what a step needs before the step runs. The daemon looks first, so asking for a
// program that is already here costs one request.
import { url, type Endpoint } from "./api";
import { open, type Stream } from "./streams";

/** Git could not be installed; the message says why. */
export class MissingGit extends Error {}

/** Have `id` (`git`, `gh`, or a coding agent) installed, with Git. `doing` hears each step in
 *  words, and `opened` gets the stream, whose close stops the installer. Rejects with the daemon's reason. */
export function ensureTool(ep: Endpoint, id: string, doing: (what?: string) => void, opened?: (stream: Stream) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    let why: string | undefined;
    const stream = open(url(ep, "/api/coding-agents/install", { id }), ep.token, (events) => {
      for (const e of events) {
        if (e.event === "doing") doing(String(e.data));
        else if (e.event === "fatal") why = String(e.data);
        else if (e.event === "done") done = true;
      }
    }, (error) => {
      doing(undefined);
      if (done) resolve();
      else reject(new Error(why ?? error ?? "The install stopped before it finished."));
    }, "POST");
    opened?.(stream);
  });
}

/** Run an agent's own sign-in, which opens the browser. `page` gets the address it is finished
 *  at. Rejects when it ends without the person signed in. */
export function signInTool(ep: Endpoint, id: string, page: (address: string) => void, opened: (stream: Stream) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    opened(open(url(ep, "/api/coding-agents/login", { id }), ep.token, (events) => {
      for (const e of events) {
        const address = e.event === "line" && /https:\/\/\S+/.exec(String(e.data))?.[0];
        if (address) page(address);
        if (e.event === "done") done = String(e.data) === "0";
      }
    }, () => (done ? resolve() : reject(new Error("The sign-in did not finish.")))));
  });
}
