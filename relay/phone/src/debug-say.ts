// Simulator gestures are loaded only for a development build launched with --say.
/** A development build's `--say`: types into the lane's own field and presses its own Send,
 *  once the lane has drawn them, so the path under test is the one a thumb takes. Words that
 *  begin `!pic ` first put a drawn picture through the lane's own file input, and `!tap` presses
 *  what a selector names. */
export function say(words: string, tries = 40) {
  // Taps need no lane open, so a screen can be photographed with no keyboard ever raised.
  if (words.startsWith("!tap ")) return void steps(words.slice(5).split(" >> "));
  const field = document.querySelector<HTMLTextAreaElement>(".compose textarea");
  if (!field || field.disabled) return void (tries && setTimeout(() => say(words, tries - 1), 250));
  // `!tap <selector>` presses every element matching it instead: a row, Stop, a card's button.
  // `!tap <selector>` presses what it names instead; `a >> b` presses each in turn, waiting for
  // it to exist, and a last step of `type:words` types into the terminal's field and sends.
  const pictured = words.startsWith("!pic ");
  if (pictured) void picture();
  field.value = pictured ? words.slice(5) : words;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const press = (left = 60) => {
    const go = document.querySelector<HTMLButtonElement>(".message-row .message-action");
    // With a picture, Send waits for its thumbnail: the upload has finished.
    if (go && !go.disabled && (!pictured || document.querySelector(".pictures canvas"))) return go.click();
    if (left) setTimeout(() => press(left - 1), 250);
  };
  setTimeout(press, 300);
}

/** A development build's chained presses; see `say`. */
function steps(left: string[], tries = 60) {
  const [step, ...rest] = left;
  if (!step) return;
  const again = () => void (tries && setTimeout(() => steps(left, tries - 1), 250));
  if (step.startsWith("type:")) {
    // Into the live terminal as a keyboard would: its own hidden field takes the text.
    const field = document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
    if (!field) return again();
    field.focus();
    document.execCommand("insertText", false, step.slice(5));
    return void setTimeout(() => steps(rest), 600);
  }
  if (step.startsWith("at:")) {
    // A tap on the browser's picture, at a fraction of it: `at:0.5,0.2`.
    const shot = document.querySelector<HTMLCanvasElement>(".browser-shot canvas");
    const box = shot?.getBoundingClientRect();
    if (!shot || !box?.width || !document.querySelector(".browser-frame.zoomed")) return again();
    const [x, y] = step.slice(3).split(",").map(Number);
    shot.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + box.width * x, clientY: box.top + box.height * y }));
    return void setTimeout(() => steps(rest), 2500);
  }
  if (step.startsWith("page:")) {
    // Into the browser tab's own field, then its Send.
    const field = document.querySelector<HTMLInputElement>(".browser-foot .term-field");
    if (!field || field.disabled) return again();
    field.value = step.slice(5);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return void setTimeout(() => (document.querySelector<HTMLButtonElement>(".browser-foot .go.send")?.click(), setTimeout(() => steps(rest), 4000)), 400);
  }
  const found = [...document.querySelectorAll<HTMLElement>(step)].filter((el) => !(el as HTMLButtonElement).disabled);
  if (!found.length) return again();
  found.forEach((el) => el.click());
  setTimeout(() => steps(rest), 600);
}

/** A picture with words an agent can read back, given to the file input as a chosen photo is. */
async function picture() {
  const canvas = document.createElement("canvas");
  canvas.width = 2400;
  canvas.height = 1600;
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = "#1c1c1e";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = "#cdee1f";
  pen.font = "bold 220px sans-serif";
  pen.fillText("PURPLE OTTER 47", 160, 860);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  const input = document.querySelector<HTMLInputElement>(".compose-row input[type=file]");
  if (!blob || !input) return;
  const chosen = new DataTransfer();
  chosen.items.add(new File([blob], "drawn.png", { type: "image/png" }));
  input.files = chosen.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
