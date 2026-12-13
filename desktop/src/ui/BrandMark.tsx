/** Oya Factory's mark: Oya's overlapping pair, as two rounded squares — the browser keeps the
 *  rings, so the two apps are siblings and never the same icon. The app icon draws the same
 *  geometry (`packaging/icon.py`); here it fills the box, and its front follows the theme. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 512 512" fill="none" aria-hidden="true">
    <rect x="153.5" y="153.5" width="292" height="292" rx="71" stroke="var(--lime)" strokeWidth="61" />
    <rect x="66.5" y="66.5" width="292" height="292" rx="71" stroke="var(--text)" strokeWidth="61" />
  </svg>;
}
