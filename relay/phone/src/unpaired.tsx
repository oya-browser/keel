// Load the native pairing screen only when this phone needs to choose a computer.
import { useState } from "preact/hooks";
import { checkPermissions, Format, openAppSettings, requestPermissions, scan } from "@tauri-apps/plugin-barcode-scanner";
import { AppTile, Icon } from "./icons";
import type { Pairing } from "./link";

/** What the first screen says, by what just happened. */
const SAID = {
  start: { title: "Pair this phone with your computer", body: "", alert: false },
  notOurs: { title: "This isn’t an Oya Factory code.", body: "Scan the one under Pair a phone on your computer.", alert: true },
  notALink: { title: "The copied text isn’t a pairing link.", body: "On your computer, choose Pair a phone, then Copy link.", alert: true },
  failed: { title: "Couldn’t reach your computer.", body: "Check that this phone is on the same network, or scan a new code.", alert: true },
  noCamera: { title: "Camera access is off.", body: "Turn on Camera for Oya Factory in Settings, or choose Copy link on your computer and paste it here.", alert: true },
} as const;

/** The camera, asked for the first time if need be. False when the person said no. */
async function camera(): Promise<boolean> {
  const now = await checkPermissions();
  if (now === "granted") return true;
  return (await requestPermissions()) === "granted";
}

/** Nothing paired yet: the person scans the code on the computer, or pastes its link. */
export function Unpaired({ parseLink, use, said: first = "start" }: { parseLink: typeof import("./link").parseLink; use(pairing: Pairing): void; said?: keyof typeof SAID }) {
  const [said, setSaid] = useState<keyof typeof SAID>(first);
  const [scanning, setScanning] = useState(false);
  const scanCode = async () => {
    setScanning(true);
    try {
      if (!(await camera().catch(() => false))) return setSaid("noCamera");
      const scanned = await scan({ windowed: false, formats: [Format.QRCode] }).catch(() => undefined);
      if (!scanned) return;
      const pairing = parseLink(scanned.content);
      if (pairing) use(pairing);
      else setSaid("notOurs");
    } finally {
      setScanning(false);
    }
  };
  // A field to paste into, not a clipboard read: iOS asks before a page reads the clipboard,
  // and in the app's web view that read never answered. Pasting into a field needs no asking.
  const [pasting, setPasting] = useState(false);
  const typed = (text: string) => {
    if (!text.trim()) return;
    const pairing = parseLink(text);
    if (pairing) use(pairing);
    else setSaid("notALink");
  };
  const { title, body, alert } = SAID[said];
  return (
    <main class="pair">
      <AppTile />
      <div class="pair-body" role={alert ? "alert" : "status"}>
        <h1 tabIndex={-1}>{title}</h1>
        {body && <p class="dim">{body}</p>}
        {said === "start" && (
          <ol class="steps">
            <li><span class="badge"><Icon name="laptop" size={22} /></span><span><b>Open Oya Factory</b><span class="dim">On the computer your lanes run on.</span></span></li>
            <li><span class="badge"><Icon name="link" size={22} /></span><span><b>Choose Pair a phone</b><span class="dim">It shows a code for this phone.</span></span></li>
            <li><span class="badge"><Icon name="scan" size={22} /></span><span><b>Scan the code</b><span class="dim">Then confirm on the computer.</span></span></li>
          </ol>
        )}
      </div>
      <div class="pair-actions">
        {said === "noCamera" ? (
          <button class="wide primary" onClick={() => void openAppSettings()}>Open Settings</button>
        ) : (
          <button class="wide primary" disabled={scanning} onClick={() => void scanCode()}>{scanning ? "Opening Camera…" : <><Icon name="scan" size={20} />Scan Code</>}</button>
        )}
        {pasting ? (
          <>
            <input
              class="field"
              aria-label="Pairing link"
              placeholder="Paste the link here"
              autoFocus
              autoCapitalize="off"
              autoCorrect="off"
              spellcheck={false}
              onInput={(e) => typed((e.target as HTMLInputElement).value)}
            />
            <button class="link" onClick={() => setPasting(false)}>Cancel</button>
          </>
        ) : (
          <button class="link" onClick={() => setPasting(true)}>Paste a Link Instead</button>
        )}
        {/* The app before a computer is paired: sample lanes, so there is something to look at. */}
        {!pasting && <button class="link" onClick={() => void import("./demo").then(({ DEMO }) => use(DEMO))}>See a Demo</button>}
      </div>
    </main>
  );
}
