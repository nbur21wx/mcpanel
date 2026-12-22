import { useEffect, useState } from "react";
import { App } from "./App";
import { Login } from "./Login";

type AuthState = "checking" | "in" | "out";

export interface Identity {
  username: string;
  role: "admin" | "viewer";
}

/** Gate the UI behind a session, checked against the panel on load. */
export function Gate() {
  const [auth, setAuth] = useState<AuthState>("checking");
  const [identity, setIdentity] = useState<Identity | null>(null);

  // Runs on load, and again after signing in puts us back to "checking".
  useEffect(() => {
    if (auth !== "checking") return;
    let cancelled = false;
    fetch("/api/auth/me")
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setAuth("out");
          return;
        }
        const body = (await res.json()) as Identity;
        setIdentity(body);
        setAuth("in");
      })
      .catch(() => {
        if (!cancelled) setAuth("out");
      });
    return () => {
      cancelled = true;
    };
  }, [auth]);

  if (auth === "checking") return <main className="login-screen"><p>Loading…</p></main>;
  if (auth === "out") return <Login onSuccess={() => setAuth("checking")} />;

  if (!identity) {
    return <main className="login-screen"><p>Loading…</p></main>;
  }

  return (
    <App
      identity={identity}
      onSignOut={async () => {
        await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
        setIdentity(null);
        setAuth("out");
      }}
    />
  );
}
