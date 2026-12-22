import { useEffect, useState } from "react";

export interface ServerLocation {
  agentId: string;
  duplicated: boolean;
}

export interface Health {
  ok: boolean;
  agents: number;
  browsers: number;
  servers: string[];
  agentIds: string[];
  locations: Record<string, ServerLocation>;
  duplicates: string[];
}

export interface AgentInfo {
  /** Connected agents, sorted. */
  agentIds: string[];
  /** server id -> owning agent. */
  locations: Record<string, ServerLocation>;
  /** Server ids claimed by more than one agent. */
  duplicates: string[];
}

/**
 * Polls /healthz for agent and ownership data. It is the only endpoint that
 * exposes which agent owns a server, so it is polled rather than pushed.
 */
export function useAgents(intervalMs = 5000): AgentInfo {
  const [info, setInfo] = useState<AgentInfo>({
    agentIds: [],
    locations: {},
    duplicates: [],
  });

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch("/healthz");
        if (!res.ok) return;
        const body = (await res.json()) as Health;
        if (cancelled) return;
        setInfo({
          agentIds: Array.isArray(body.agentIds) ? body.agentIds : [],
          locations: body.locations ?? {},
          duplicates: Array.isArray(body.duplicates) ? body.duplicates : [],
        });
      } catch {
        // Transient failures keep the last known data.
      }
    };

    void load();
    const timer = setInterval(() => void load(), intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [intervalMs]);

  return info;
}
