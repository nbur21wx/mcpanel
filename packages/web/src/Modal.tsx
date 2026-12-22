import { useLayoutEffect, useRef, type ReactNode } from "react";
import { IconX } from "./Icons";

/**
 * Overlay dialog. Renders above the app so the console keeps its state while
 * a form is open. The native <dialog> traps focus and restores it on close.
 */
export function Modal({
  title,
  onClose,
  children,
  footer,
  wide = false,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);

  // Layout effect: close() must run while the dialog is still in the document
  // for the browser to hand focus back to whatever opened it.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`modal${wide ? " wide" : ""}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        // The browser can force a dialog shut; keep React state in step.
        if (!ref.current?.open) onClose();
      }}
      onMouseDown={(event) => {
        // Only a click on the backdrop itself closes.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-frame">
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            <IconX />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </dialog>
  );
}
