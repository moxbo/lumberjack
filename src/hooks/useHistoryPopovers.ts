import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

interface PopoverPosition {
  left: number;
  top: number;
  width: number;
}

/** Anchor a portaled history list to its input, including while scrolling. */
export function useHistoryPopovers(
  inputRef: RefObject<HTMLInputElement | null>,
  open: boolean,
  dismiss: () => void,
) {
  const popRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    function reposition() {
      const rect = inputRef.current?.getBoundingClientRect();
      if (!rect) return;
      const left = Math.round(rect.left);
      const top = Math.round(rect.bottom + 2);
      const width = Math.round(rect.width);
      setPosition((prev) =>
        prev?.left === left && prev.top === top && prev.width === width
          ? prev
          : { left, top, width },
      );
    }
    function onOutside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !inputRef.current?.contains(event.target) &&
        !popRef.current?.contains(event.target)
      )
        dismiss();
    }
    reposition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("pointerdown", onOutside, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("pointerdown", onOutside, true);
    };
  }, [open, inputRef, dismiss]);

  return { popRef, position: open ? position : null };
}
