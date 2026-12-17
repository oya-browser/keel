// A browser target is known only after the computer confirms a tap. A new tap, stream,
// page key or handoff invalidates the previous field before another reply can arrive.
type Focus = "none" | "text" | "password";

/** A new element key prevents a password field's value surviving a new field of the same type. */
export interface Field {
  focus: Focus;
  text: string;
  generation: number;
}

/** Keep transient input out of drafts. Only the latest tap may enable a field. */
export function browserInput(draw: (field: Field) => void) {
  let current: Field = { focus: "none", text: "", generation: 0 };
  const show = (field: Field) => {
    current = field;
    draw(field);
  };
  function clear() {
    show({ focus: "none", text: "", generation: current.generation + 1 });
    const generation = current.generation;
    return (focused?: string) => {
      if (current.generation === generation && (focused === "text" || focused === "password")) {
        show({ ...current, focus: focused });
      }
    };
  }
  return {
    clear,
    field: () => current,
    edit(field: Field, text: string) {
      if (field.generation === current.generation && current.focus !== "none") show({ ...current, text });
    },
  };
}
