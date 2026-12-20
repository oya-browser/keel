// Failed dynamic imports can stay rejected for the lifetime of a browser page.
// A retry requests the same built asset at a fresh URL, keeping the paired session and draft mounted.
type Chunk = "chat-views" | "suggestions" | "next-message";

/** Only the build's hashed sibling files are eligible. Resolve against this module, never chat text. */
export function retryAsset(name: Chunk, filename: string, attempt: number): string | undefined {
  if (!new RegExp(`^${name}-[A-Z0-9]+\\.js$`).test(filename)) return;
  return new URL(filename + "?retry=" + attempt, import.meta.url).href;
}

/** Coalesce subscribers, keep successes, and retry only after a reader requests another load. */
export function chatLoader<T>(name: Chunk, load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  let failures = 0;
  return () => {
    if (pending) return pending;
    const file = failures && document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
    const url = file && retryAsset(name, file, failures);
    pending = (url ? import(url) as Promise<T> : load()).catch((error) => {
      failures++;
      pending = undefined;
      throw error;
    });
    return pending;
  };
}
