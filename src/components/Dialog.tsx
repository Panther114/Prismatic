import {X} from "lucide-react";
import {useEffect, useId, useRef, type FormEvent, type ReactNode} from "react";
import {useEvent} from "../hooks/useEvent";

type Props = {
  title: string;
  className?: string;
  children: ReactNode;
  onClose: () => void;
  onSubmit?: () => void;
};

/** Modal window. Escape and a click outside close it; focus stays inside and returns afterwards. */
export function Dialog({title, className = "", children, onClose, onSubmit}: Props) {
  const titleId = useId();
  const root = useRef<HTMLFormElement>(null);
  const pressedOutside = useRef(false);
  const onKey = useEvent((event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !root.current) return;
    const items = [...root.current.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")]
      .filter((item) => !item.matches(":disabled") && item.offsetParent !== null);
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge || !root.current.contains(document.activeElement)) {
      event.preventDefault();
      (event.shiftKey ? items.at(-1) : items[0])?.focus();
    }
  });

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (!root.current?.contains(previous)) {
      (root.current?.querySelector<HTMLElement>("[data-autofocus]") ?? root.current)?.focus();
    }
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, [onKey]);

  return (
    <div
      className="confirm-overlay"
      role="presentation"
      onPointerDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // Text selections that end outside the window must not close it.
        if (event.target === event.currentTarget && pressedOutside.current) onClose();
      }}
    >
      <form
        ref={root}
        className={`confirm-dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit?.();
        }}
      >
        <div className="confirm-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="confirm-close" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        {children}
      </form>
    </div>
  );
}

export type Confirmation = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
};

export function ConfirmDialog({title, body, confirmLabel, danger, onConfirm, onClose}: Confirmation & {onClose: () => void}) {
  const confirm = () => {
    onClose();
    onConfirm();
  };
  return (
    <Dialog title={title} onClose={onClose} onSubmit={confirm}>
      <p>{body}</p>
      <div className="confirm-actions">
        <button type="button" className="confirm-cancel" onClick={onClose}>Cancel</button>
        <button type="submit" className={`confirm-ok ${danger ? "danger" : ""}`} data-autofocus>{confirmLabel}</button>
      </div>
    </Dialog>
  );
}
