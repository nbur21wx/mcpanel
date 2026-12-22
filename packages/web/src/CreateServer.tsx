import { useEffect, useState } from "react";
import type { NewServer } from "./api";
import { Alert } from "./ui";
import { TYPE_NAMES } from "./format";

const TYPES = ["VANILLA", "PAPER", "FABRIC", "QUILT", "FORGE", "NEOFORGE"];

interface GameVersion {
  id: string;
  stable: boolean;
}

export function CreateServer({
  onCreate,
  onCancel,
  busy,
  error,
  agentIds,
  existingPorts,
}: {
  onCreate: (spec: NewServer) => Promise<boolean>;
  onCancel: () => void;
  busy: boolean;
  error: string | null;
  /** Connected agents; more than one means the user must choose. */
  agentIds: string[];
  /** Ports already in use, so a new server does not collide. */
  existingPorts: number[];
}) {
  const [form, setForm] = useState<NewServer>(() => ({
    id: "",
    type: "PAPER",
    version: "",
    memoryMb: 2048,
    cpus: 2,
    port: nextFreePort(existingPorts),
  }));

  const [versions, setVersions] = useState<GameVersion[] | null>(null);
  const [versionError, setVersionError] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setVersions(null);
    setVersionError(false);
    fetch(`/api/versions?type=${form.type}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`${res.status}`);
        return (await res.json()) as GameVersion[];
      })
      .then((list) => {
        if (!cancelled) setVersions(list);
      })
      .catch(() => {
        if (!cancelled) setVersionError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [form.type]);

  const shown = (versions ?? []).filter((v) => showAll || v.stable);

  // Keep the chosen version if this type has it, else take the newest release.
  useEffect(() => {
    if (!versions) return;
    setForm((prev) => {
      const list = versions.filter((v) => showAll || v.stable);
      if (list.some((v) => v.id === prev.version)) return prev;
      return { ...prev, version: (list[0] ?? versions[0])?.id ?? "" };
    });
  }, [versions, showAll]);

  const update = <K extends keyof NewServer>(key: K, value: NewServer[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  // With several agents the choice is mandatory; with one it is implied.
  const needsChoice = agentIds.length > 1;
  const selectedAgent = form.agentId ?? (agentIds.length === 1 ? agentIds[0] : "");
  const submitBlocked =
    agentIds.length === 0 || (needsChoice && !form.agentId) || !form.version;

  return (
    <form
      className="create-form"
      onSubmit={async (event) => {
        event.preventDefault();
        const spec: NewServer = selectedAgent
          ? { ...form, agentId: selectedAgent }
          : { ...form, agentId: undefined };
        await onCreate(spec);
      }}
    >
      <div className="row wrap">
        <label className="field" style={{ flex: 1, minWidth: 180 }}>
          <span id="server-id-label">Server ID</span>
          <input
            aria-labelledby="server-id-label"
            aria-describedby="server-id-hint"
            className="input"
            required
            data-autofocus
            pattern="^[a-z0-9][a-z0-9\-]{1,30}$"
            title="lowercase letters, digits, dashes (2-31 chars)"
            placeholder="survival"
            value={form.id}
            onChange={(e) => update("id", e.target.value)}
          />
          <span className="hint" id="server-id-hint">Lowercase letters, numbers and dashes</span>
        </label>

        <label className="field" style={{ flex: 1, minWidth: 180 }}>
          <span>Agent</span>
          <select
            className="select"
            required={needsChoice}
            value={selectedAgent}
            disabled={!needsChoice}
            onChange={(e) => update("agentId", e.target.value || undefined)}
          >
            {needsChoice && <option value="">Choose an agent…</option>}
            {agentIds.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="row wrap">
        <label className="field" style={{ flex: 1 }}>
          <span>Type</span>
          <select
            className="select"
            value={form.type}
            onChange={(e) => update("type", e.target.value)}
          >
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_NAMES[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span>Version</span>
          {versionError ? (
            <input
              className="input"
              required
              placeholder="e.g. 1.21.4"
              value={form.version}
              onChange={(e) => update("version", e.target.value.trim())}
            />
          ) : (
            <select
              className="select"
              value={form.version}
              disabled={!versions}
              onChange={(e) => update("version", e.target.value)}
            >
              {!versions && <option value={form.version}>Loading versions…</option>}
              {shown.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id}
                </option>
              ))}
            </select>
          )}
        </label>
      </div>

      <label className="check">
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        Include snapshots and pre-releases
      </label>
      {versionError && (
        <Alert>Could not load the version list. Type a version instead.</Alert>
      )}

      <div className="row wrap">
        <label className="field" style={{ flex: 1 }}>
          <span>Java heap (MB)</span>
          <input
            className="input"
            type="number"
            min={512}
            max={16384}
            step={512}
            required
            value={Number.isNaN(form.memoryMb) ? "" : form.memoryMb}
            onChange={(e) => update("memoryMb", e.target.valueAsNumber)}
          />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span>CPUs</span>
          <input
            className="input"
            type="number"
            min={0.5}
            max={8}
            step={0.5}
            required
            value={Number.isNaN(form.cpus) ? "" : form.cpus}
            onChange={(e) => update("cpus", e.target.valueAsNumber)}
          />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span id="port-label">Port</span>
          <input
            aria-labelledby="port-label"
            aria-describedby={existingPorts.includes(form.port) ? "port-warn" : undefined}
            className="input"
            type="number"
            min={1024}
            max={65535}
            required
            value={Number.isNaN(form.port) ? "" : form.port}
            onChange={(e) => update("port", e.target.valueAsNumber)}
          />
          {existingPorts.includes(form.port) && (
            <span className="hint-warn" id="port-warn">Already in use</span>
          )}
        </label>
      </div>

      <p className="hint">The server's memory limit is the heap plus 25%, at least 1 GB.</p>

      {error && <Alert>{error}</Alert>}
      {busy && (
        <p className="hint" role="status">
          The first server on a new Java version downloads it first. That can take several minutes.
        </p>
      )}
      {needsChoice && !form.agentId && <p className="hint">Choose an agent to continue.</p>}

      <div className="actions form-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy || submitBlocked}>
          {busy ? "Creating…" : "Create"}
        </button>
      </div>
    </form>
  );
}

/** Lowest port at or above 25565 that nothing else is using. */
export function nextFreePort(used: number[]): number {
  const taken = new Set(used);
  let port = 25565;
  while (taken.has(port) && port < 65535) port += 1;
  return port;
}
