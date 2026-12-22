import { useState } from "react";
import { Alert } from "./ui";

/** Change-password form; rendered inside a modal. */
export function ChangePassword({ onDone }: { onDone: () => void }) {
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mismatch, setMismatch] = useState(false);

  return (
    <form
      className="create-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (newPassword !== confirm) {
          setMismatch(true);
          event.currentTarget.querySelector<HTMLInputElement>("[name=confirm]")?.focus();
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const res = await fetch("/api/auth/password", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ currentPassword, newPassword }),
          });
          if (!res.ok) {
            const body = (await res.json().catch(() => null)) as { error?: string } | null;
            setError(body?.error ?? `${res.status}`);
            return;
          }
          onDone();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="field">
        <span>Current password</span>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          required
          data-autofocus
          value={currentPassword}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </label>
      <label className="field">
        <span id="new-password-label">New password</span>
        <input
          aria-labelledby="new-password-label"
          aria-describedby="new-password-hint"
          className="input"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={newPassword}
          onChange={(e) => {
            setNew(e.target.value);
            setMismatch(false);
          }}
        />
        <span className="hint" id="new-password-hint">At least 8 characters</span>
      </label>
      <label className="field">
        <span id="confirm-password-label">Confirm new password</span>
        <input
          name="confirm"
          aria-labelledby="confirm-password-label"
          aria-invalid={mismatch || undefined}
          aria-describedby={mismatch ? "confirm-error" : undefined}
          className="input"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={confirm}
          onChange={(e) => {
            setConfirm(e.target.value);
            setMismatch(false);
          }}
        />
      </label>
      {mismatch && (
        <p className="error" id="confirm-error" role="alert">
          New passwords do not match
        </p>
      )}

      {error && <Alert>{error}</Alert>}

      <div className="actions form-actions">
        <button type="button" className="btn" onClick={onDone} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Change password"}
        </button>
      </div>
    </form>
  );
}
