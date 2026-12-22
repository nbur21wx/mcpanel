import { useCallback, useEffect, useState } from "react";
import { IconTrash } from "./Icons";
import { Alert, useConfirm } from "./ui";

interface UserRow {
  id: string;
  username: string;
  role: "admin" | "viewer";
  createdAt: string;
}

/** User management; rendered inside a modal. */
export function Users({ currentUser }: { currentUser: string }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"admin" | "viewer">("viewer");
  const confirm = useConfirm();

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/users");
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `${res.status}`);
      }
      setUsers((await res.json()) as UserRow[]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = async (fn: () => Promise<Response>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `${res.status}`);
      }
      await refresh();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="users-panel">
      {error && <Alert>{error}</Alert>}

      <ul className="list filelist">
        {users.map((user) => (
          <li key={user.id}>
            <span className="avatar">{user.username.slice(0, 1)}</span>
            <span className="item-main">
              <span className="item-title">{user.username}</span>
              {user.username === currentUser && <span className="item-sub">You</span>}
            </span>
            <select
              className="select select-sm"
              aria-label={`role for ${user.username}`}
              value={user.role}
              disabled={busy || user.username === currentUser}
              title={
                user.username === currentUser ? "cannot change your own role" : undefined
              }
              onChange={async (e) => {
                const next = e.target.value;
                const ok = await confirm({
                  title: "Change role",
                  message: `Make ${user.username} ${next === "admin" ? "an admin" : "a viewer"}?`,
                  action: "Change role",
                });
                if (!ok) return;
                void act(() =>
                  fetch(`/api/users/${user.id}`, {
                    method: "PATCH",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ role: next }),
                  }),
                );
              }}
            >
              <option value="admin">Admin</option>
              <option value="viewer">Viewer</option>
            </select>
            <button
              className="btn btn-ghost btn-ghost-danger btn-icon"
              disabled={busy || user.username === currentUser}
              title={
                user.username === currentUser ? "cannot delete yourself" : "delete user"
              }
              aria-label={`delete user ${user.username}`}
              onClick={async () => {
                const ok = await confirm({
                  title: "Delete user",
                  message: `Delete ${user.username}? They will no longer be able to sign in.`,
                  action: "Delete",
                });
                if (ok) void act(() => fetch(`/api/users/${user.id}`, { method: "DELETE" }));
              }}
            >
              <IconTrash size={14} />
            </button>
          </li>
        ))}
      </ul>

      <form
        className="newuser"
        onSubmit={async (event) => {
          event.preventDefault();
          const ok = await act(() =>
            fetch("/api/users", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ username, password, role }),
            }),
          );
          if (ok) {
            setUsername("");
            setPassword("");
            setRole("viewer");
          }
        }}
      >
        <div className="row wrap">
          <label className="field" style={{ flex: 1, minWidth: 140 }}>
            <span id="username-label">Username</span>
            <input
              aria-labelledby="username-label"
              aria-describedby="username-hint"
              className="input"
              required
              minLength={3}
              maxLength={32}
              pattern="^[a-zA-Z0-9_.\-]{3,32}$"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <span className="hint" id="username-hint">3–32 letters, numbers, . _ -</span>
          </label>
          <label className="field" style={{ flex: 1, minWidth: 140 }}>
            <span id="password-label">Password</span>
            <input
              aria-labelledby="password-label"
              aria-describedby="password-hint"
              className="input"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <span className="hint" id="password-hint">At least 8 characters</span>
          </label>
          <label className="field field-fixed">
            <span>Role</span>
            <select
              className="select"
              value={role}
              onChange={(e) => setRole(e.target.value as "admin" | "viewer")}
            >
              <option value="viewer">Viewer</option>
              <option value="admin">Admin</option>
            </select>
          </label>
        </div>
        <div className="actions form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Add user"}
          </button>
        </div>
      </form>
    </div>
  );
}
