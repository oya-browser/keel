// Keep a completed merge's cleanup warning visible after the sidebar drops the lane.
/** The next lane may be unrelated, so this message belongs to the window. */
export function FinishNotice({ warning, dismiss }: { warning?: string; dismiss(): void }) {
  if (!warning) return null;
  return (
    <aside className="finish-notice" aria-label="Merge cleanup">
      <span role="status">{warning}</span>
      <button className="link" onClick={dismiss}>Dismiss</button>
    </aside>
  );
}
