import { useEffect, useState } from "react";
import { Login } from "./components/Login";
import { Shell } from "./components/Shell";
import type { Api } from "./lib/types";

type Access = "checking" | "admin" | "notAdmin" | "error";

export function App({ api, configured = true }: { api: Api; configured?: boolean }) {
  /** null until the browser's stored session has been looked at. */
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [access, setAccess] = useState<Access>("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!configured) return;
    let alive = true;
    api.hasSession().then(
      (v) => { if (alive) setSignedIn(v); },
      () => { if (alive) setSignedIn(false); },
    );
    // Only record the change here; the access check runs in the effect below.
    const stop = api.onSessionChange((v) => setSignedIn(v));
    return () => {
      alive = false;
      stop();
    };
  }, [api, configured]);

  useEffect(() => {
    // Also when signed out: the next sign-in must show nothing until it has its own answer.
    setAccess("checking");
    if (signedIn !== true) return;
    let alive = true;
    api.isAdmin().then(
      (ok) => { if (alive) setAccess(ok ? "admin" : "notAdmin"); },
      // A failed check is not "no access": the network may simply be down.
      () => { if (alive) setAccess("error"); },
    );
    return () => { alive = false; };
  }, [api, signedIn, attempt]);

  if (!configured) {
    return <p className="card">This page was built without its settings. See docs/deployment/dashboard.md.</p>;
  }
  if (signedIn === null) return <p className="card">Loading…</p>;
  if (!signedIn) return <Login api={api} />;
  if (access === "checking") return <p className="card">Loading…</p>;
  if (access === "error") {
    return (
      <div className="card">
        <p>Could not check your access.</p>
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </div>
    );
  }
  if (access === "notAdmin") {
    return (
      <div className="card">
        <p>This account has no access to mamaTracker.</p>
        <button type="button" onClick={() => void api.signOut()}>Sign out</button>
      </div>
    );
  }
  return <Shell api={api} />;
}
