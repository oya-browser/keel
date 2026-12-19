// Keep Home and session startup independent of the history and provider picker.
import { useState } from "preact/hooks";
import type { Controller, Project } from "./controller";
import { deferred } from "./deferred";

const Picker = deferred("sessions", () => import("./session-picker").then((m) => m.Picker));

/** Keep the trigger reachable even in a project with no open lanes. */
export function SessionActions({ app, project }: { app: Controller; project: Project }) {
  const [mode, choose] = useState<"History" | "New chat">();
  return (
    <div class="session-actions">
      <button class="link" onClick={() => choose("History")}>History</button>
      <button class="link" onClick={() => choose("New chat")}>+ New</button>
      {mode && <Picker app={app} project={project} mode={mode} dismiss={() => choose(undefined)} />}
    </div>
  );
}
