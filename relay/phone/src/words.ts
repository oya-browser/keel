// The sentences the page says about the connection, in one place so the pairing screen and
// the banner over the other screens cannot say different things about the same state.
import type { Why } from "./connection";

export interface Notice {
  title: string;
  body: string;
}

/** What each reason the connection stopped reads as. `name` is the computer's. */
export const STOPPED: Record<Why, (name: string) => Notice> = {
  offline: (name) => ({ title: `${name} is offline.`, body: "Open Oya Factory on it and keep it awake." }),
  // Says where to look and nothing about buying: the App Store takes no mention of a purchase
  // made outside the app.
  "no-plan": (name) => ({ title: "4G is paused.", body: `Check the Oya account on ${name}. Wi-Fi and Tailscale still work.` }),
  "signed-out": (name) => ({ title: "4G is paused.", body: `Sign in on ${name}: Settings › Devices.` }),
  unchecked: (name) => ({ title: `Couldn’t check the account on ${name}.`, body: "Trying again. Wi-Fi and Tailscale still work." }),
  "too-many": (name) => ({ title: `Too many phones are connected to ${name}.`, body: "Close Oya Factory on another phone, then try again." }),
  impostor: () => ({ title: "This is not the computer you paired.", body: "Nothing was sent. Pair again from your computer." }),
};

/** After this long reconnecting, the banner says what to check. */
export const STILL_TRYING_MS = 30_000;

/** What to check after `STILL_TRYING_MS`, by how the phone was paired. */
export const STILL_TRYING: Record<"wifi" | "tailscale" | "relay", (name: string) => Notice> = {
  wifi: (name) => ({ title: `Can’t reach ${name}.`, body: `This phone was paired on ${name}’s Wi-Fi, so it connects only there. To use it anywhere, pair again with 4G chosen in Settings › Devices on the computer.` }),
  tailscale: (name) => ({ title: `Can’t reach ${name}.`, body: `Check that Tailscale is on, on this phone and on ${name}.` }),
  relay: (name) => ({ title: `Can’t reach ${name}.`, body: `Check that ${name} is awake and Oya Factory is open.` }),
};

/** "123 456": the code as the computer draws it. */
export const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

/** What is not on the phone yet, said rather than discovered. */
export const NOT_YET = "Not on the phone yet: starting or finishing lanes, pull requests, previews and settings.";
