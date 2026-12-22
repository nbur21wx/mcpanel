import { useCallback, useEffect, useState } from "react";

export interface FileEntry {
  name: string;
  size: number;
  isDir: boolean;
  modified: string;
}

export interface BackupEntry {
  id: string;
  sizeBytes: number;
  createdAt: string;
}

const BASE = "/api";

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(detail?.error ?? `${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

/** File listing and editing for one server. */
export function useFiles(serverId: string | null) {
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [cwd, setCwd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (path: string) => {
      if (!serverId) return;
      setLoading(true);
      setError(null);
      try {
        const list = await request<FileEntry[]>(
          "GET",
          `/servers/${serverId}/files?path=${encodeURIComponent(path)}`,
        );
        setEntries(list);
        setCwd(path);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [serverId],
  );

  useEffect(() => {
    setCwd("");
    if (serverId) void load("");
    else setEntries([]);
  }, [serverId, load]);

  const readFile = (path: string) =>
    request<{ content: string }>(
      "GET",
      `/servers/${serverId}/files/read?path=${encodeURIComponent(path)}`,
    ).then((r) => r.content);

  const saveFile = (path: string, content: string) =>
    request<{ ok: boolean }>("PUT", `/servers/${serverId}/files`, { path, content });

  const deleteFile = (path: string) =>
    request<{ ok: boolean }>(
      "DELETE",
      `/servers/${serverId}/files?path=${encodeURIComponent(path)}`,
    );

  return { entries, cwd, error, loading, load, readFile, saveFile, deleteFile };
}

/** Backup list and operations for one server. */
export function useBackups(serverId: string | null) {
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"create" | "restore" | "delete" | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!serverId) return;
    try {
      setBackups(await request<BackupEntry[]>("GET", `/servers/${serverId}/backups`));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    setBackups([]);
    setLoading(true);
    if (serverId) void refresh();
  }, [serverId, refresh]);

  const run = async (kind: "create" | "restore" | "delete", fn: () => Promise<unknown>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      await refresh();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  return {
    backups,
    error,
    busy,
    loading,
    refresh,
    create: () =>
      run("create", () => request("POST", `/servers/${serverId}/backups`)),
    restore: (id: string) =>
      run("restore", () => request("POST", `/servers/${serverId}/backups/${id}/restore`)),
    remove: (id: string) =>
      run("delete", () => request("POST", `/servers/${serverId}/backups/${id}/delete`)),
  };
}

export interface ServerRecord {
  id: string;
  type: string;
  version: string;
  memoryMb: number;
  cpus: number;
  port: number;
  rconPort: number;
  createdAt: string;
}

/** Server specs, refreshed when the panel reports a change. */
export function useServerRecords(reloadKey: string) {
  const [records, setRecords] = useState<ServerRecord[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/servers")
      .then((res) => (res.ok ? res.json() : []))
      .then((body: ServerRecord[]) => {
        if (!cancelled) setRecords(body);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  return records;
}

export interface NewServer {
  id: string;
  type: string;
  version: string;
  memoryMb: number;
  cpus: number;
  port: number;
  /** Which agent should host it; required when several are connected. */
  agentId?: string;
}

/** Create and control servers. */
export function useServers() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    error,
    busy,
    clearError: () => setError(null),
    create: (spec: NewServer) =>
      run(() => request("POST", "/servers", spec)),
    start: (id: string) => run(() => request("POST", `/servers/${id}/start`)),
    stop: (id: string) => run(() => request("POST", `/servers/${id}/stop`)),
    restart: (id: string) => run(() => request("POST", `/servers/${id}/restart`)),
    remove: (id: string) => run(() => request("POST", `/servers/${id}/delete`)),
  };
}
