/** Shared building blocks so every screen looks and behaves the same. */
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { Modal } from "./Modal";

/** Title row at the top of every tab: name and summary left, actions right. */
export function ViewHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="view-head">
      <div className="view-title">
        <h3>{title}</h3>
        {description && <span>{description}</span>}
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}

export function Empty({
  icon,
  title,
  children,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      {icon}
      <p className="muted">{title}</p>
      {children && <span>{children}</span>}
    </div>
  );
}

export function Alert({ kind = "error", children }: { kind?: "error" | "ok"; children: ReactNode }) {
  return (
    <p className={kind} role={kind === "error" ? "alert" : "status"}>
      {children}
    </p>
  );
}

interface Question {
  title: string;
  message: string;
  /** Verb on the confirming button, e.g. "Delete". */
  action: string;
}

type Ask = (question: Question) => Promise<boolean>;

const ConfirmContext = createContext<Ask>(async () => false);

/** `await confirm({...})`: an in-app replacement for window.confirm. */
export function useConfirm(): Ask {
  return useContext(ConfirmContext);
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<(Question & { resolve: (ok: boolean) => void }) | null>(
    null,
  );

  const ask = useCallback<Ask>(
    (question) => new Promise((resolve) => setPending({ ...question, resolve })),
    [],
  );

  const answer = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {pending && (
        <Modal
          title={pending.title}
          onClose={() => answer(false)}
          footer={
            <>
              <button type="button" className="btn" data-autofocus onClick={() => answer(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-danger" onClick={() => answer(true)}>
                {pending.action}
              </button>
            </>
          }
        >
          <p className="confirm-message">{pending.message}</p>
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}
