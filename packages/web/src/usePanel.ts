import { useEffect, useMemo, useRef, useState } from "react";
import type { ServerMetrics } from "../../agent/src/protocol";

export type AgentMessage =
  | { type: "hello"; servers: string[] }
  | { type: "console"; server: string; lines: string[] }
  | { type: "status"; server: string; state: ServerState }
  | { type: "metrics"; server: string; metrics: ServerMetrics }
  | { type: "error"; server?: string; message: string }
  | { type: "removed"; server: string };

export type ServerState = "created" | "starting" | "running" | "stopping" | "stopped" | "missing";

export type ConnectionState = "connecting" | "open" | "closed";

export interface PanelApi {
  connection: ConnectionState;
  statuses: Record<string, ServerState>;
  lines: Record<string, string[]>;
  /** Lines dropped from the front of each capped buffer. */
  dropped: Record<string, number>;
  sendCommand: (server: string, command: string) => void;
  /** Recent samples per server, oldest first. */
  metrics: Record<string, ServerMetrics[]>;
  /** A new object each time, so a repeated message is reported again. */
  lastError: { message: string } | null;
}

/** Keep at most this many console lines per server in the browser. */
const MAX_LINES = 2000;
/** Five minutes of samples; the panel replays the same amount. */
const MAX_SAMPLES = 60;

function socketUrl(): string {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}/ws`;
}

/** Connect to the panel, keeping console history and status in React state. */
export function usePanel(): PanelApi {
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [statuses, setStatuses] = useState<Record<string, ServerState>>({});
  const [logs, setLogs] = useState<Record<string, { lines: string[]; dropped: number }>>({});
  const [metrics, setMetrics] = useState<Record<string, ServerMetrics[]>>({});
  const [lastError, setLastError] = useState<{ message: string } | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const retryRef = useRef(0);

  useEffect(() => {
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      setConnection("connecting");
      const socket = new WebSocket(socketUrl());
      socketRef.current = socket;

      socket.onopen = () => {
        retryRef.current = 0;
        setConnection("open");
        // The panel replays its history on connect.
        setMetrics({});
      };

      socket.onmessage = (event) => {
        const msg = parse(event.data);
        if (!msg) return;

        if (msg.type === "console") {
          setLogs((prev) => {
            const existing = prev[msg.server] ?? { lines: [], dropped: 0 };
            const combined = [...existing.lines, ...msg.lines];
            // Cap history, remembering how many lines fell off the front so the
            // console can skip them instead of redrawing everything.
            const overflow = Math.max(0, combined.length - MAX_LINES);
            return {
              ...prev,
              [msg.server]: {
                lines: overflow > 0 ? combined.slice(overflow) : combined,
                dropped: existing.dropped + overflow,
              },
            };
          });
        } else if (msg.type === "metrics") {
          setMetrics((prev) => ({
            ...prev,
            [msg.server]: [...(prev[msg.server] ?? []), msg.metrics].slice(-MAX_SAMPLES),
          }));
        } else if (msg.type === "status") {
          setStatuses((prev) => ({ ...prev, [msg.server]: msg.state }));
        } else if (msg.type === "removed") {
          const without = <T,>({ [msg.server]: _gone, ...rest }: Record<string, T>) => rest;
          setStatuses(without);
          setLogs(without);
          setMetrics(without);
        } else if (msg.type === "error") {
          setLastError({ message: msg.message });
        } else if (msg.type === "hello") {
          setStatuses((prev) => {
            const next = { ...prev };
            for (const server of msg.servers) {
              next[server] ??= "created";
            }
            return next;
          });
        }
      };

      socket.onclose = () => {
        setConnection("closed");
        if (disposed) return;
        // Exponential backoff capped at 10s.
        const delay = Math.min(1000 * 2 ** retryRef.current, 10_000);
        retryRef.current += 1;
        setTimeout(connect, delay);
      };

      socket.onerror = () => {
        socket.close();
      };
    };

    connect();
    return () => {
      disposed = true;
      socketRef.current?.close();
    };
  }, []);

  const sendCommand = (server: string, command: string) => {
    setLastError(null);
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) {
      setLastError({ message: "not connected to panel" });
      return;
    }
    socket.send(JSON.stringify({ type: "command", server, command }));
  };

  const lines = useMemo(
    () => Object.fromEntries(Object.entries(logs).map(([k, v]) => [k, v.lines])),
    [logs],
  );
  const dropped = useMemo(
    () => Object.fromEntries(Object.entries(logs).map(([k, v]) => [k, v.dropped])),
    [logs],
  );

  return { connection, statuses, lines, dropped, metrics, sendCommand, lastError };
}

function parse(raw: unknown): AgentMessage | null {
  if (typeof raw !== "string") return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && "type" in value) {
      return value as AgentMessage;
    }
    return null;
  } catch {
    return null;
  }
}
