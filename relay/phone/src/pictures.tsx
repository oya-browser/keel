// Both Chat and Terminal show uploaded JPEGs from memory, without a public or persisted URL.
import { useEffect, useRef } from "preact/hooks";
import { Icon, Spinner } from "./icons";
import type { Attached } from "./controller";

/** A thumbnail's side in device pixels: 64pt at 3x. */
const THUMB_PX = 192;

/** A picture waiting to go with the next message: what the computer holds, and a preview of it. */
export type Picture = Attached & { bytes: Uint8Array };

/** A picture's thumbnail, drawn on a canvas: the page's content policy takes no image that is
 *  not one of its own files, and a `blob:` preview is exactly that. */
function Thumb({ bytes }: { bytes: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    void createImageBitmap(new Blob([bytes as BlobPart])).then((picture) => {
      const el = canvas.current;
      if (!el) return picture.close();
      // Cover the square, as `object-fit: cover` would.
      const side = Math.min(picture.width, picture.height);
      el.getContext("2d")?.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, el.width, el.height);
      picture.close();
    }, () => undefined);
  }, [bytes]);
  return <canvas ref={canvas} width={THUMB_PX} height={THUMB_PX} aria-hidden="true" />;
}

/** Offer removal before the upload is submitted as part of a message. */
export function Pictures({ pictures, adding, remove, disabled }: { disabled?: boolean; pictures: Picture[]; adding: boolean; remove(path: string): void }) {
  if (!pictures.length && !adding) return null;
  return (
    <ul class="pictures" aria-label="Attached pictures">
      {pictures.map((picture) => (
        <li key={picture.path}>
          <Thumb bytes={picture.bytes} />
          <button disabled={disabled} aria-label="Remove picture" onClick={() => remove(picture.path)}><Icon name="close" size={12} /></button>
        </li>
      ))}
      {adding && <li class="adding" role="status" aria-label="Attaching picture"><Spinner size={18} /></li>}
    </ul>
  );
}
