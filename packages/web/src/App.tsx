import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Backups } from "./Backups";
import { ChangePassword } from "./ChangePassword";
import { Console } from "./Console";
import { CreateServer } from "./CreateServer";
import { Files } from "./Files";
import { Mods } from "./Mods";
import { Overview } from "./Overview";
import { Modal } from "./Modal";
import { Schedules } from "./Schedules";
import { Stats } from "./Stats";
import { Users } from "./Users";
import { useBackups, useFiles, useServerRecords, useServers } from "./api";
import { useAgents } from "./useAgents";
import { TYPE_NAMES } from "./format";
import { useConfirm } from "./ui";
import { BlockIcon } from "./BlockIcon";
import { usePanel, type ServerState } from "./usePanel";
import type { Identity } from "./Gate";
import {
  IconAlert,
  IconArchive,
  IconCheck,
  IconClock,
  IconDashboard,
  IconFolder,
  IconKey,
  IconLogout,
  IconPlay,
  IconPlus,
  IconPuzzle,
  IconRestart,
  IconServer,
  IconStop,
  IconTerminal,
  IconTrash,
  IconUsers,
  IconX,
} from "./Icons";
import type { IconProps } from "./Icons";

const STATE_LABEL: Record<ServerState, string> = {
  created: "created",
  starting: "starting",
  running: "running",
  stopping: "stopping",
  stopped: "stopped",
  missing: "missing",
};

type Tab = "dashboard" | "console" | "files" | "mods" | "backups" | "schedules";

const TABS: Array<{
  id: Tab;
  label: string;
  icon: (props: IconProps) => React.JSX.Element;
  adminOnly?: boolean;
}> = [
  { id: "dashboard", label: "Dashboard", icon: IconDashboard },
  { id: "console", label: "Console", icon: IconTerminal },
  { id: "files", label: "Files", icon: IconFolder },
  { id: "mods", label: "Mods", icon: IconPuzzle },
  { id: "backups", label: "Backups", icon: IconArchive, adminOnly: true },
  { id: "schedules", label: "Schedules", icon: IconClock, adminOnly: true },
];

interface Toast {
  id: number;
  kind: "error" | "ok";
  message: string;
}

export function App({
  identity,
  onSignOut,
}: {
  identity: Identity;
  onSignOut: () => void;
}) {
  const isAdmin = identity.role === "admin";
  const { connection, statuses, lines, dropped, metrics, sendCommand, lastError } = usePanel();
  const serversApi = useServers();
  const agents = useAgents();

  const servers = useMemo(() => Object.keys(statuses).sort(), [statuses]);
  // The address holds the server and tab, so a refresh or a shared link keeps your place.
  const [fromUrl] = useState(() => location.hash.slice(2).split("/"));
  const [selected, setSelected] = useState<string | null>(fromUrl[0] || null);
  const [tab, setTab] = useState<Tab>(
    () => TABS.find((t) => t.id === fromUrl[1] && (isAdmin || !t.adminOnly))?.id ?? "dashboard",
  );
  const [dialog, setDialog] = useState<null | "create" | "users" | "password">(null);
  const [recordsKey, setRecordsKey] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);

  // Also refetch when servers appear: the agent may connect after the page does.
  const records = useServerRecords(`${recordsKey}:${servers.join()}`);
  // No selection, or one that does not exist (yet, or any more), shows the overview.
  const active = selected && servers.includes(selected) ? selected : null;
  const record = records.find((r) => r.id === active) ?? null;
  const activeState: ServerState = active ? (statuses[active] ?? "missing") : "missing";
  const running = activeState === "running";
  const history = (active ? metrics[active] : undefined) ?? [];
  const latest = history[history.length - 1];

  const confirm = useConfirm();
  const unsavedRef = useRef(false);
  const setUnsaved = useCallback((dirty: boolean) => {
    unsavedRef.current = dirty;
  }, []);
  /** Run `go` unless the user wants to keep their unsaved edits. */
  const leaveEditor = async (go: () => void) => {
    const ok =
      !unsavedRef.current ||
      (await confirm({
        title: "Discard changes",
        message: "The open file has unsaved changes that will be lost.",
        action: "Discard",
      }));
    if (ok) go();
  };

  const commandHistory = useRef<Record<string, string[]>>({});
  const files = useFiles(active);
  const backups = useBackups(active);

  const notify = (kind: Toast["kind"], message: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, kind === "error" ? 8000 : 4000);
  };

  // Surface socket and action errors without stealing focus.
  useEffect(() => {
    if (lastError) notify("error", lastError.message);
  }, [lastError]);
  useEffect(() => {
    if (serversApi.error) notify("error", serversApi.error);
  }, [serversApi.error]);

  useEffect(() => {
    // Leave the address alone while the server it names is still loading.
    if (!selected) window.history.replaceState(null, "", "#/");
    else if (active) window.history.replaceState(null, "", `#/${active}/${tab}`);
    // On phones the server list is a sideways strip.
    document
      .querySelector(".sidebar [aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected, active, tab]);

  const select = (server: string | null) => {
    if (server === selected) return;
    void leaveEditor(() => {
      window.history.pushState(null, "", server ? `#/${server}/${tab}` : "#/");
      setSelected(server);
    });
  };

  // Back and forward move between the places pushed above.
  useEffect(() => {
    const onPop = () => {
      const [server, next] = location.hash.slice(2).split("/");
      const to = server || null;
      const toTab =
        TABS.find((t) => t.id === next && (isAdmin || !t.adminOnly))?.id ?? "dashboard";
      if (to === selected && (to === null || toTab === tab)) return;
      const stay = selected ? `#/${selected}/${tab}` : "#/";
      let left = false;
      void leaveEditor(() => {
        left = true;
        if (location.hash !== (to ? `#/${to}/${toTab}` : "#/")) {
          window.history.replaceState(null, "", to ? `#/${to}/${toTab}` : "#/");
        }
        setSelected(to);
        if (to) setTab(toTab);
      }).then(() => {
        // Kept the unsaved edits: put the address back.
        if (!left) window.history.pushState(null, "", stay);
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  });

  const openCreate = () => {
    serversApi.clearError();
    setDialog("create");
  };

  // Servers grouped by the machine that runs them.
  const owner = (server: string) => agents.locations[server]?.agentId ?? "";
  const machines = [...new Set([...agents.agentIds, ...servers.map(owner)])]
    .sort()
    .map((id) => ({ id, servers: servers.filter((s) => owner(s) === id) }));

  const lifecycle = async (action: "start" | "stop" | "restart" | "remove") => {
    if (!active) return;
    const online = running && latest?.rcon ? latest.online : 0;
    if ((action === "stop" || action === "restart") && online > 0) {
      const verb = action === "stop" ? "Stop" : "Restart";
      const confirmed = await confirm({
        title: `${verb} server`,
        message: `${online} ${online === 1 ? "player is" : "players are"} online and will be disconnected.`,
        action: verb,
      });
      if (!confirmed) return;
    }
    if (action === "remove") {
      const confirmed = await confirm({
        title: "Delete server",
        message: `Delete ${active}? Its container is removed. World files stay in the agent's data folder.`,
        action: "Delete server",
      });
      if (!confirmed) return;
      const ok = await serversApi.remove(active);
      if (ok) {
        setRecordsKey((k) => k + 1);
        setSelected(null);
        notify("ok", `Deleted ${active}`);
      }
      return;
    }
    const ok = await serversApi[action](active);
    if (ok) notify("ok", `Sent ${action} to ${active}`);
  };

  return (
    <div className="app">
      <a
        className="skip"
        href="#content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="appbar">
        <h1 className="logo">
          <span className="mark">
            <IconServer size={13} />
          </span>
          mcpanel
        </h1>
        <span className="link-state" role="status">
          <span className={`dot ${connection}`} />
          <span className="link-text">
            {connection === "open" ? "Online" : connection === "connecting" ? "Connecting" : "Offline"}
          </span>
        </span>
        <div className="spacer" />
        {isAdmin && (
          <button
            className="btn btn-icon"
            onClick={() => setDialog("users")}
            title="manage users"
            aria-label="manage users"
          >
            <IconUsers />
          </button>
        )}
        <button
          className="btn btn-icon"
          onClick={() => setDialog("password")}
          title="change password"
          aria-label="change password"
        >
          <IconKey />
        </button>
        <button className="btn btn-icon" onClick={() => void leaveEditor(onSignOut)} title="sign out" aria-label="sign out">
          <IconLogout />
        </button>
      </header>

      <nav className="sidebar" aria-label="servers">
        <button
          className="root-node"
          aria-current={active ? undefined : "page"}
          onClick={() => select(null)}
        >
          <IconDashboard size={15} /> Overview
        </button>

        <div className="sidebar-scroll">
          {machines.length === 0 ? (
            <p className="sidebar-empty">
              {connection === "open" ? "No servers yet." : "Connecting to the panel…"}
            </p>
          ) : (
            <ul className="servers">
              {machines.map((machine) => (
                <li key={machine.id} className="machine">
                  <span className="machine-name">
                    <IconServer size={13} /> {machine.id || "Unassigned"}
                  </span>
                  <ul>
                    {machine.servers.length === 0 && <li className="none">No servers</li>}
                    {machine.servers.map((server) => {
                      const state = statuses[server] ?? "missing";
                      const port = records.find((r) => r.id === server)?.port;
                      const conflict = agents.locations[server]?.duplicated;
                      return (
                        <li key={server}>
                          <button
                            className={server === active ? "active" : undefined}
                            onClick={() => select(server)}
                            aria-current={server === active ? "page" : undefined}
                            title={conflict ? "claimed by more than one agent" : server}
                          >
                            <span className="cube">
                              <BlockIcon state={state} size={15} />
                            </span>
                            <span className="name">{server}</span>
                            <span className="state">
                              {conflict ? "conflict" : STATE_LABEL[state]}
                            </span>
                            <span className="port">{port ? `:${port}` : ""}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
          {isAdmin && (
            <button
              className="new-server"
              onClick={openCreate}
              disabled={agents.agentIds.length === 0}
              aria-label="New server"
              title={agents.agentIds.length === 0 ? "no agent connected" : "create a server"}
            >
              <IconPlus size={14} /> <span className="btn-label">New server</span>
            </button>
          )}
        </div>

        <footer className="sidebar-foot">
          <span className="avatar">{identity.username.slice(0, 1)}</span>
          <span className="who">
            <span className="username">{identity.username}</span>
            <span className="role">{identity.role === "admin" ? "Administrator" : "Viewer"}</span>
          </span>
        </footer>
      </nav>

      <main className="main" id="content" tabIndex={-1}>
        {active ? (
          <>
            <header className="topbar">
              <BlockIcon state={activeState} size={22} />
              <div className="title">
                <h2>{active}</h2>
                <span className="meta">
                  {record ? (
                    <>
                      <span>
                        {TYPE_NAMES[record.type] ?? record.type} {record.version}
                      </span>
                      <span>{record.memoryMb} MB heap</span>
                    </>
                  ) : (
                    <span>no details yet</span>
                  )}
                  {running && latest?.rcon && (
                    <>
                      <span>
                        {latest.online}
                        {latest.max ? `/${latest.max}` : ""} players
                      </span>
                      {latest.tps[0] !== undefined && <span>{latest.tps[0].toFixed(1)} TPS</span>}
                    </>
                  )}
                </span>
              </div>

              <span className={`badge ${activeState}`}>{STATE_LABEL[activeState]}</span>

              {agents.locations[active] && (
                <span
                  className={`agent-chip${agents.locations[active].duplicated ? " duplicated" : ""}`}
                  title={
                    agents.locations[active].duplicated
                      ? "more than one agent claims this server id"
                      : "owning agent"
                  }
                >
                  {agents.locations[active].duplicated ? (
                    <IconAlert size={12} />
                  ) : (
                    <IconServer size={12} />
                  )}
                  {agents.locations[active].agentId}
                </span>
              )}

              {isAdmin && (
                <div className="lifecycle">
                  {running || activeState === "starting" ? (
                    <>
                      <button
                        className="btn"
                        onClick={() => void lifecycle("restart")}
                        disabled={serversApi.busy || !running}
                        aria-label="Restart"
                        title="Restart"
                      >
                        <IconRestart size={14} /> <span className="btn-label">Restart</span>
                      </button>
                      <button
                        className="btn"
                        onClick={() => void lifecycle("stop")}
                        disabled={serversApi.busy}
                        aria-label="Stop"
                        title="Stop"
                      >
                        <IconStop size={14} /> <span className="btn-label">Stop</span>
                      </button>
                    </>
                  ) : (
                    <button
                      className="btn btn-primary"
                      onClick={() => void lifecycle("start")}
                      disabled={
                        serversApi.busy || activeState === "missing" || activeState === "stopping"
                      }
                    >
                      <IconPlay size={14} /> Start
                    </button>
                  )}
                  <button
                    className="btn btn-ghost btn-ghost-danger btn-icon"
                    onClick={() => void lifecycle("remove")}
                    disabled={serversApi.busy}
                    title="delete server"
                    aria-label="delete server"
                  >
                    <IconTrash />
                  </button>
                </div>
              )}
            </header>

            <nav className="tabs">
              {TABS.filter((t) => isAdmin || !t.adminOnly).map((entry) => {
                const Icon = entry.icon;
                return (
                  <button
                    key={entry.id}
                    className={tab === entry.id ? "active" : undefined}
                    onClick={() => {
                      if (entry.id === tab) return;
                      void leaveEditor(() => {
                        window.history.pushState(null, "", `#/${active}/${entry.id}`);
                        setTab(entry.id);
                      });
                    }}
                    aria-current={tab === entry.id ? "page" : undefined}
                  >
                    <Icon size={14} />
                    {entry.label}
                  </button>
                );
              })}
            </nav>

            {connection !== "open" && (
              <p className="banner">
                {connection === "connecting"
                  ? "Connecting to the panel…"
                  : "Disconnected from the panel — retrying with backoff."}
              </p>
            )}

            <section className="content">
              {tab === "dashboard" && (
                <Stats key={active} history={history} running={running} port={record?.port} />
              )}

              {tab === "console" && (
                <Console
                  key={active}
                  lines={lines[active] ?? []}
                  dropped={dropped[active] ?? 0}
                  disabled={!running}
                  onSubmit={(command) => sendCommand(active, command)}
                  history={(commandHistory.current[active] ??= [])}
                />
              )}

              {tab === "files" && (
                <Files
                  key={active}
                  onDirtyChange={setUnsaved}
                  entries={files.entries}
                  cwd={files.cwd}
                  loading={files.loading}
                  error={files.error}
                  onNavigate={(path) => void files.load(path)}
                  onRead={files.readFile}
                  onSave={files.saveFile}
                  onDelete={async (path) => {
                    await files.deleteFile(path);
                    await files.load(files.cwd);
                  }}
                />
              )}

              {tab === "mods" && <Mods key={active} serverId={active} />}
              {tab === "schedules" && <Schedules key={active} serverId={active} />}
              {tab === "backups" && (
                <Backups
                  running={running || activeState === "starting"}
                  backups={backups.backups}
                  busy={backups.busy}
                  error={backups.error}
                  loading={backups.loading}
                  onCreate={async () => {
                    if (await backups.create()) notify("ok", `Backed up ${active}`);
                  }}
                  onRestore={async (id) => {
                    if (await backups.restore(id)) notify("ok", `Restored ${active}`);
                  }}
                  onDelete={async (id) => {
                    if (await backups.remove(id)) notify("ok", "Backup deleted");
                  }}
                />
              )}
            </section>
          </>
        ) : (
          <>
            <header className="topbar">
              <IconDashboard size={22} />
              <div className="title">
                <h2>Overview</h2>
                <span className="meta">
                  <span>Every server on every connected machine</span>
                </span>
              </div>
            </header>
            {connection !== "open" && (
              <p className="banner">
                {connection === "connecting"
                  ? "Connecting to the panel…"
                  : "Disconnected from the panel — retrying with backoff."}
              </p>
            )}
            <section className="content">
              <Overview
                servers={servers}
                statuses={statuses}
                metrics={metrics}
                records={records}
                agents={agents}
                canCreate={isAdmin && agents.agentIds.length > 0}
                onCreate={openCreate}
                onSelect={select}
              />
            </section>
          </>
        )}
      </main>

      {dialog === "create" && (
        <Modal title="New server" onClose={() => setDialog(null)}>
          <CreateServer
            existingPorts={records.map((r) => r.port)}
            agentIds={agents.agentIds}
            busy={serversApi.busy}
            error={serversApi.error}
            onCreate={async (spec) => {
              const ok = await serversApi.create(spec);
              if (ok) {
                setRecordsKey((k) => k + 1);
                setDialog(null);
                notify("ok", `Created ${spec.id}`);
              }
              return ok;
            }}
            onCancel={() => setDialog(null)}
          />
        </Modal>
      )}

      {dialog === "users" && (
        <Modal title="Users" onClose={() => setDialog(null)} wide>
          <Users currentUser={identity.username} />
        </Modal>
      )}

      {dialog === "password" && (
        <Modal title="Change password" onClose={() => setDialog(null)}>
          <ChangePassword onDone={() => setDialog(null)} />
        </Modal>
      )}

      <div className="toasts" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.kind}`}>
            {toast.kind === "error" ? <IconAlert size={16} /> : <IconCheck size={16} />}
            <span>{toast.message}</span>
            <button
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              aria-label="dismiss"
            >
              <IconX size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
