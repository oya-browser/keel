// A new user's first ten minutes, by the words on the buttons. Prints what was seen at each step,
// and keeps a picture of it. Exits 1 when a step a new user needs did not happen.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const [, , system, shots] = process.argv;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now(); let n = 0; const bad = [];
const say = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s`, ...a);

/** WebView2, through its own debugging port. */
async function windows() {
  let page;
  for (let i = 0; i < 60 && !page; i++) { page = (await fetch("http://127.0.0.1:9222/json").then((r) => r.json(), () => [])).find((p) => p.type === "page"); await sleep(500); }
  if (!page) throw new Error("the app's window never opened");
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result ?? d); waiting.delete(d.id); };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  const press = async ([x, y]) => { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
  const at = (pick) => run(`(()=>{const e=${pick}; if(!e) return null; e.scrollIntoView({block:'nearest'}); const r=e.getBoundingClientRect(); return [r.x+r.width/2,r.y+r.height/2]})()`);
  return {
    text: () => run("document.body.innerText"),
    click: async (words, first) => { const p = await at(`[...document.querySelectorAll('button,[role=radio],[role=menuitem],[role=tab]')].filter(e=>!e.disabled&&e.offsetParent&&(e.innerText.trim().startsWith(${JSON.stringify(words)})||(e.ariaLabel??"").startsWith(${JSON.stringify(words)}))).at(${first ? 0 : -1})`); if (p) await press(p); return !!p; },
    type: async (words) => { const p = await at("[...document.querySelectorAll('textarea')].filter(e=>e.offsetParent).at(-1)"); if (!p) return false; await press(p); await send("Input.insertText", { text: words }); await sleep(300); for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined }); return true; },
    shot: async (file) => writeFileSync(file, Buffer.from((await send("Page.captureScreenshot")).data, "base64")),
  };
}
/** WKWebView, through accessibility, as a screen reader would. */
function mac() {
  const ax = (...a) => { try { return execFileSync("/tmp/drv/ax", a, { encoding: "utf8", timeout: 30_000 }).trim(); } catch (e) { return String(e.stdout ?? "").trim() || "FAILED"; } };
  return { text: async () => ax("text"), click: async (w, first) => ax("click", w, ...(first ? ["--first"] : [])) === "OK", type: async (w) => ax("type", w) === "OK", shot: async (f) => { try { execFileSync("screencapture", ["-x", f]); } catch { say("no picture"); } } };
}
const ui = system === "mac" ? mac() : await windows();
const shot = (name) => ui.shot(`${shots}/${String(++n).padStart(2, "0")}-${name}.png`);
async function until(words, seconds) {
  const end = Date.now() + seconds * 1000; let text = "";
  while (Date.now() < end) { text = (await ui.text()) ?? ""; const hit = words.find((w) => text.includes(w)); if (hit) return hit; await sleep(1000); }
  say("waited for", words.join(" | "), "and saw:", text.replace(/\s+/g, " ").slice(-700));
}
async function click(words, wait = 1500, first = false) { for (let i = 0; i < 8; i++) { for (const w of [words].flat()) if (await ui.click(w, first)) { await sleep(wait); return true; } await sleep(1000); } say("no button:", words); await shot("no-button"); return false; }
const fail = (why) => { bad.push(why); say("PROBLEM:", why); };
const line = async (re) => ((await ui.text()) ?? "").split("\n").filter((l) => re.test(l)).slice(0, 4).join(" / ");

if (!await until(["Open a project to start"], 40)) fail("no welcome screen");
await shot("open"); say("welcome screen");
await click("New project"); await until(["Create project"], 10); await shot("new-project");
await click("Create project");
if (!await until(["Set up and start"], 60)) fail("the project was not created");
await shot("start");
let done = 0;
for (const agent of ["Claude", "Codex", "Antigravity"]) {
  await click(agent);
  const began = Date.now();
  if (!await click(["Set up and start", "Continue setup"], 500)) { fail(`${agent}: nothing to press`); continue; }
  const got = await until(["Finish signing in", "Couldn't", "Couldn’t", "Open lane anyway"], 240);
  await shot(agent); say(agent, "→", got, `after ${((Date.now() - began) / 1000).toFixed(0)}s`);
  if (got !== "Finish signing in") fail(`${agent}: ${await line(/Couldn/) || "no sign-in step"}`);
  await until(["Open the sign-in page"], 20); await click("Cancel", 4000); await shot(`${agent}-cancelled`);
  const missing = ((await ui.text()) ?? "").split("Not installed").length - 1;
  if (missing > 3 - done++) fail(`${agent}: still says it is not installed`);
}
await click("OpenCode"); await click(["Set up and start", "Start with", "Continue setup"], 500);
if (!await until(["What are we building"], 240)) fail(`OpenCode: ${await line(/Couldn/) || "no lane"}`);
await shot("opencode-lane");
await ui.type("Create hello.html with a heading that says Hello") || fail("nowhere to type");
let cards = 0, ended;
for (let i = 0; i < 12 && !ended; i++) {
  const got = await until(["See changes", "Not saved", "Did not finish", "Use Keel Memory?", "Allow once"], 150);
  if (got === "Use Keel Memory?" || got === "Allow once") { cards++; await shot("asked"); await click("Allow", 3000); } else { ended = got ?? "nothing"; }
}
await sleep(4000); await shot("first-message");
say("first message →", ended, "| questions asked:", cards, "|", await line(/Not saved|was not committed|uncommitted|Failed/));
if (ended !== "See changes" || /Not saved|was not committed/.test(await ui.text())) fail(`first message: ${ended} ${await line(/Not saved|was not committed/)}`);
if (cards) fail(`${cards} questions before a new file`);
// Claude signed out: the message has to end in a way to sign in.
await click("New lane in"); await click("In the project", 1500, true); await until(["What are we building"], 15);
await ui.type("Say hello"); const out = await until(["Sign in", "Did not finish", "Failed"], 90);
await sleep(2000); await shot("claude-signed-out"); say("signed-out Claude →", await line(/sign|log ?in|missing|Failed/i));
if (out !== "Sign in" && !/Sign in/.test(await ui.text())) fail("signed-out Claude offers no sign-in");
say(bad.length ? `${bad.length} problems:\n - ${bad.join("\n - ")}` : "everything a new user needs worked");
process.exit(bad.length ? 1 : 0);
