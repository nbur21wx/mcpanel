import { useEffect, useState } from "react";
import { IconPuzzle, IconSearch } from "./Icons";
import { Alert, Empty, ViewHeader } from "./ui";

interface ModResult {
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
}

export function Mods({ serverId }: { serverId: string }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ModResult[]>([]);
  const [installDir, setInstallDir] = useState("mods");
  const [projectType, setProjectType] = useState("mod");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  /** Where each mod installed this visit ended up, by slug. */
  const [installed, setInstalled] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<{ slug: string; message: string } | null>(null);
  const [busySlug, setBusySlug] = useState<string | null>(null);

  const search = async (term: string) => {
    setLoading(true);
    setError(null);
    setFailed(null);
    try {
      const res = await fetch(
        `/api/servers/${serverId}/mods?q=${encodeURIComponent(term)}`,
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `${res.status}`);
      }
      const body = (await res.json()) as {
        results: ModResult[];
        installDir: string;
        projectType: string;
      };
      setResults(body.results);
      setInstallDir(body.installDir);
      setProjectType(body.projectType);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  // Load something useful on open.
  useEffect(() => {
    void search("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  const install = async (slug: string) => {
    setBusySlug(slug);
    setFailed(null);
    try {
      const res = await fetch(`/api/servers/${serverId}/mods`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      const body = (await res.json().catch(() => null)) as
        | { path?: string; error?: string }
        | null;
      if (!res.ok) throw new Error(body?.error ?? `${res.status}`);
      setInstalled((prev) => ({ ...prev, [slug]: body?.path ?? slug }));
    } catch (err) {
      setFailed({ slug, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusySlug(null);
    }
  };

  return (
    <div className="view mods">
      <ViewHeader
        title={projectType === "plugin" ? "Plugins" : "Mods"}
        description={
          <>
            From Modrinth, installed to <code>{installDir}/</code>
          </>
        }
      />

      <form
        className="toolbar mods-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          void search(query);
        }}
      >
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${projectType}s…`}
          aria-label={`search ${projectType}s`}
          autoComplete="off"
        />
        <button type="submit" className="btn btn-primary" disabled={loading}>
          <IconSearch size={14} /> {loading ? "Searching…" : "Search"}
        </button>
      </form>

      {error && <Alert>{error}</Alert>}

      {results.length === 0 ? (
        <Empty icon={<IconPuzzle size={20} />} title={loading ? "Searching…" : "No results"} />
      ) : (
        <ul className="list modlist">
          {results.map((mod) => (
            <li key={mod.slug}>
              <div className="item-main">
                <span className="item-title">{mod.title}</span>
                <span className="item-sub">
                  {mod.author} · {formatDownloads(mod.downloads)}
                </span>
                <p className="item-desc">{mod.description}</p>
                {installed[mod.slug] && (
                  <Alert kind="ok">
                    Installed to {installed[mod.slug]}. Restart the server to load it.
                  </Alert>
                )}
                {failed?.slug === mod.slug && <Alert>{failed.message}</Alert>}
              </div>
              <button
                onClick={() => void install(mod.slug)}
                disabled={busySlug !== null || mod.slug in installed}
                className="btn btn-sm"
              >
                {busySlug === mod.slug ? "Installing…" : mod.slug in installed ? "Installed" : "Install"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function formatDownloads(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M downloads`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K downloads`;
  return `${n} downloads`;
}
