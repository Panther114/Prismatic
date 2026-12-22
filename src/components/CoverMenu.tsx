import {Crop, FolderOpen, ImageDown, RotateCcw} from "lucide-react";
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {isRealCover} from "../lib/coverUtils";
import type {Track} from "../types";

export type CoverMenuState = {track: Track; x: number; y: number};

type Props = {
  menu: CoverMenuState;
  onClose: () => void;
  onSearch: (track: Track) => void;
  onCrop: (track: Track) => void;
  onChooseFile: (track: Track) => void;
  onRestore: (track: Track) => void;
};

const EDGE = 8;

/** Right-click menu for album artwork. */
export function CoverMenu({menu, onClose, onSearch, onCrop, onChooseFile, onRestore}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({left: menu.x, top: menu.y});
  const {track} = menu;
  const hasCover = isRealCover(track.coverUrl);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const {width, height} = element.getBoundingClientRect();
    setPosition({
      left: Math.max(EDGE, Math.min(menu.x, window.innerWidth - width - EDGE)),
      top: Math.max(EDGE, menu.y + height + EDGE > window.innerHeight ? menu.y - height : menu.y),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    root.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = Array.from(root.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
      if (!items.length) return;
      event.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      items[event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length].focus();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const run = (action: (track: Track) => void) => () => {
    onClose();
    action(track);
  };

  return createPortal(
    <div ref={root} className="context-menu cover-menu" role="menu" style={position} onContextMenu={(event) => event.preventDefault()}>
      <div className="context-menu-title" aria-hidden="true">{track.title}</div>
      <button type="button" role="menuitem" onClick={run(onSearch)}><ImageDown size={13} />Fetch cover…</button>
      <button type="button" role="menuitem" onClick={run(onCrop)} disabled={!hasCover}><Crop size={13} />Crop cover…</button>
      <button type="button" role="menuitem" onClick={run(onChooseFile)}><FolderOpen size={13} />Choose image file…</button>
      {track.customCover ? (
        <>
          <div className="context-separator" role="separator" />
          <button type="button" role="menuitem" onClick={run(onRestore)}><RotateCcw size={13} />Restore original cover</button>
        </>
      ) : null}
    </div>,
    document.body,
  );
}
