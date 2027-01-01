import { useRef, type MouseEvent } from "react";

// macOS may emit contextmenu instead of click for Control + primary click.
// Consume only one event per gesture, leaving plain secondary clicks alone.
export function useControlClick() {
  const handled = useRef<{ target: HTMLElement; type: string } | null>(null);
  return (toggle: (shift: boolean) => void) => {
    function control(e: MouseEvent<HTMLElement>) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (
        handled.current?.target === e.currentTarget &&
        handled.current.type !== e.type
      ) {
        handled.current = null;
        return;
      }
      handled.current = { target: e.currentTarget, type: e.type };
      toggle(e.shiftKey);
    }
    return {
      onPointerDownCapture() {
        handled.current = null;
      },
      onContextMenuCapture: control,
      onClickCapture: control,
    };
  };
}
