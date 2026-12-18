// An inline patch belongs to the call that supplied it, even after the checkout changes.
import { useMemo, type ReactNode } from "react";
import type { Call } from "../reduce";
import { editPreview, GLANCE_FILES, type FileEdit } from "../edit-preview";
import { glance } from "../edit-lines";
import { InlineDiff } from "./InlineDiff";
import { Copy } from "./Markdown";
import { Icon } from "./icons";

function Counts({ counts }: { counts?: { adds: number; dels: number } }) {
  return counts && <span className="activity-counts"><span className="adds">+{counts.adds}</span> <span className="dels">−{counts.dels}</span></span>;
}

function FileRows({ file, open, multiple, proposed }: { file: FileEdit; open: boolean; multiple: boolean; proposed: boolean }) {
  const { lines, path } = file;
  return <div className="edit-file">
    {multiple && <div className="edit-file-name">
      {!proposed && lines && <span>{file.verb}</span>}<code>{path}</code><Counts counts={lines} />
    </div>}
    {lines?.rows.length ? <InlineDiff rows={open ? lines.rows : glance(lines.rows)} signs path={path} /> :
      !lines?.clipped && <span className="small faint">Diff unavailable</span>}
    {open && lines?.clipped && <div className="small faint">Preview shortened. See the recorded input below.</div>}
  </div>;
}

function Recorded({ call, paths }: { call?: Call; paths?: string[] }) {
  const input = paths?.join("\n") ?? (call?.input && JSON.stringify(call.input, null, 2));
  return <div className="activity-body">
    {call?.reason && <p>{call.reason}</p>}
    {input && <><Copy text={input} /><pre tabIndex={0}>{input}</pre></>}
    {call?.output && <><Copy text={call.output} /><pre tabIndex={0}>{call.output}</pre></>}
    {!!call?.cut && <p className="small faint">Output truncated by the agent stream ({call.cut} characters omitted).</p>}
  </div>;
}

/** Keep the disclosure mounted so keyboard focus and the lane's saved open state survive updates. */
export function ChatEdit({ call, paths, open, toggle, children }: {
  call?: Call; paths?: string[]; open: boolean; toggle(): void; children?: ReactNode;
}) {
  const edit = useMemo(() => editPreview(call, paths), [call, paths]);
  const multiple = edit.count > 1;
  const name = multiple ? edit.count + " files" : edit.files[0]?.path;
  const files = open ? edit.files : edit.files.slice(0, GLANCE_FILES);
  return <div className="chat-row chat-activity chat-edit">
    <button type="button" className="edit-toggle" aria-expanded={open} onClick={toggle}>
      <Icon name={open ? "chevron-down" : "chevron-right"} />
      <strong className={call?.state === "failed" ? "failed" : ""}>{edit.verb}</strong>
      {name && <code>{name}</code>}<Counts counts={edit.totals} />
      <span className="edit-link">{open ? "Hide details" : "Show details"}</span>
    </button>
    {edit.proposed && <div className="small faint">Proposed changes</div>}
    {files.map((file, i) => <FileRows key={i} file={file} open={open} multiple={multiple} proposed={edit.proposed} />)}
    {!edit.count && <span className="small faint">{call?.state === "running" ? "Waiting for changes…" : "Diff unavailable"}</span>}
    {files.length < edit.count && <span className="small faint">{edit.count - files.length} more files</span>}
    {open && <><Recorded call={call} paths={paths} />{children}</>}
  </div>;
}
