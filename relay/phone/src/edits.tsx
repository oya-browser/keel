// Keep recorded input and output alongside the inline edit preview.
import { CodeHeader } from "./chat-copy";
import type { ComponentChildren } from "preact";
import { useMemo, useState } from "preact/hooks";
import { editPreview, GLANCE_FILES, type FileEdit } from "../../../desktop/src/edit-preview";
import { glance } from "../../../desktop/src/edit-lines";
import type { Call } from "../../../desktop/src/reduce";

function Counts({ counts }: { counts?: { adds: number; dels: number } }) {
  return counts && <span class="counts"><span class="add">+{counts.adds}</span> <span class="del">−{counts.dels}</span></span>;
}

function FileRows({ file, open, multiple, proposed }: { file: FileEdit; open: boolean; multiple: boolean; proposed: boolean }) {
  const { lines, path } = file;
  const rows = lines && (open ? lines.rows : glance(lines.rows));
  return <>
    {multiple && <div class="edit-name">
      {!proposed && lines && <strong>{file.verb}</strong>}<code>{path}</code><Counts counts={lines} />
    </div>}
    {rows?.length ? <div class="edit-scroll"><pre class="diff-lines hunk">{rows.map((line, i) =>
      <span key={i} class={"dl " + line.kind}><i>{line.new ?? line.old}</i><b>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</b>{line.text}</span>
    )}</pre></div> : !lines?.clipped && <div class="edit-name dim">Diff unavailable</div>}
    {open && lines?.clipped && <div class="edit-name dim">Preview shortened. See the recorded input below.</div>}
  </>;
}

function Recorded({ call, paths }: { call?: Call; paths?: string[] }) {
  return <div class="call-detail">
    {call?.reason && <p>{call.reason}</p>}
    {paths && <pre class="code">{paths.join("\n")}</pre>}
    {call?.input && <pre class="code">{JSON.stringify(call.input, null, 2)}</pre>}
    {call?.output && <><CodeHeader label="Output" text={call.output} /><pre class="code">{call.output}</pre></>}
    {!!call?.cut && <p class="dim small">Output truncated by the agent stream ({call.cut} characters omitted).</p>}
  </div>;
}

/** A top-level patch breaks a command group. A child patch stays inside its parent disclosure. */
export function ChatEdit({ call, paths, children }: { call?: Call; paths?: string[]; children?: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const edit = useMemo(() => editPreview(call, paths), [call, paths]);
  const multiple = edit.count > 1;
  const name = multiple ? edit.count + " files" : edit.files[0]?.path;
  const files = open ? edit.files : edit.files.slice(0, GLANCE_FILES);
  return <div class="calls edit">
    <button class="call-row edit-name" aria-expanded={open} onClick={() => setOpen(!open)}>
      <strong class={call?.state === "failed" ? "failed" : ""}>{edit.verb}</strong>
      {name && <code>{name}</code>}<Counts counts={edit.totals} />
      <span>{open ? "Hide details" : "Show details"}</span>
    </button>
    {edit.proposed && <div class="edit-name dim">Proposed changes</div>}
    {files.map((file, i) => <FileRows key={i} file={file} open={open} multiple={multiple} proposed={edit.proposed} />)}
    {!edit.count && <div class="edit-name dim">{call?.state === "running" ? "Waiting for changes…" : "Diff unavailable"}</div>}
    {files.length < edit.count && <div class="edit-name dim">{edit.count - files.length} more files</div>}
    {open && <><Recorded call={call} paths={paths} />{children}</>}
  </div>;
}
