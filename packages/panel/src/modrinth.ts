/**
 * Minimal Modrinth API client for the plugin/mod browser.
 *
 * Parsing functions are pure so they can be tested without network access;
 * the fetch wrappers only add HTTP.
 */
export interface ModResult {
  /** Project slug, usable as a stable id. */
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  /** Project type as Modrinth reports it. */
  projectType: string;
  categories: string[];
}

export interface ModFile {
  /** Primary download URL. */
  url: string;
  /** Filename Modrinth serves it under. */
  filename: string;
  /** Size in bytes, when reported. */
  size: number;
}

export interface ModVersion {
  id: string;
  name: string;
  versionNumber: string;
  gameVersions: string[];
  loaders: string[];
  file: ModFile | null;
}

const API = "https://api.modrinth.com/v2";

/** Which server type maps to which Modrinth loader facet. */
export function loaderFor(serverType: string): string | null {
  switch (serverType.toUpperCase()) {
    case "FABRIC":
      return "fabric";
    case "QUILT":
      return "quilt";
    case "FORGE":
      return "forge";
    case "NEOFORGE":
      return "neoforge";
    // Paper and Vanilla use Bukkit/Spigot plugins, not Modrinth loaders.
    default:
      return null;
  }
}

/** Plugins live in `plugins/`, mods in `mods/`. */
export function installDirFor(serverType: string): "plugins" | "mods" {
  switch (serverType.toUpperCase()) {
    case "PAPER":
    case "VANILLA":
      return "plugins";
    default:
      return "mods";
  }
}

/** Parse a Modrinth search response body. */
export function parseSearch(body: unknown): ModResult[] {
  if (typeof body !== "object" || body === null) return [];
  const hits = (body as { hits?: unknown }).hits;
  if (!Array.isArray(hits)) return [];

  const out: ModResult[] = [];
  for (const raw of hits) {
    if (typeof raw !== "object" || raw === null) continue;
    const hit = raw as Record<string, unknown>;
    const slug = typeof hit.slug === "string" ? hit.slug : "";
    const title = typeof hit.title === "string" ? hit.title : "";
    if (!slug || !title) continue;

    out.push({
      slug,
      title,
      description: typeof hit.description === "string" ? hit.description : "",
      author: typeof hit.author === "string" ? hit.author : "",
      downloads: typeof hit.downloads === "number" ? hit.downloads : 0,
      projectType: typeof hit.project_type === "string" ? hit.project_type : "mod",
      categories: Array.isArray(hit.categories)
        ? hit.categories.filter((c): c is string => typeof c === "string")
        : [],
    });
  }
  return out;
}

/** Parse a Modrinth project-versions response, picking the primary file. */
export function parseVersions(body: unknown): ModVersion[] {
  if (!Array.isArray(body)) return [];

  const out: ModVersion[] = [];
  for (const raw of body) {
    if (typeof raw !== "object" || raw === null) continue;
    const version = raw as Record<string, unknown>;
    const id = typeof version.id === "string" ? version.id : "";
    if (!id) continue;

    const files = Array.isArray(version.files) ? version.files : [];
    // Modrinth marks one file `primary`; fall back to the first.
    const primary =
      files.find(
        (f) =>
          typeof f === "object" && f !== null &&
          (f as { primary?: boolean }).primary === true,
      ) ?? files[0];

    let file: ModFile | null = null;
    if (typeof primary === "object" && primary !== null) {
      const f = primary as Record<string, unknown>;
      if (typeof f.url === "string" && typeof f.filename === "string") {
        file = {
          url: f.url,
          filename: f.filename,
          size: typeof f.size === "number" ? f.size : 0,
        };
      }
    }

    out.push({
      id,
      name: typeof version.name === "string" ? version.name : "",
      versionNumber: typeof version.version_number === "string" ? version.version_number : "",
      gameVersions: toStringArray(version.game_versions),
      loaders: toStringArray(version.loaders),
      file,
    });
  }
  return out;
}

/**
 * Reject a filename that would escape the install directory or is not an
 * archive. The name comes from a remote API, so it is treated as untrusted.
 */
export function safeFilename(name: string): string | null {
  if (!name || name.length > 128) return null;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return null;
  if (name.startsWith(".") || name.includes("..")) return null;
  if (!/\.(jar|zip)$/i.test(name)) return null;
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return null;
  return name;
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Search projects of the given loader/type. */
export async function searchMods(options: {
  query: string;
  projectType: "mod" | "plugin";
  loader?: string | null;
  gameVersion?: string | null;
  limit?: number;
  fetchImpl?: typeof fetch;
}): Promise<ModResult[]> {
  const doFetch = options.fetchImpl ?? fetch;
  const facets: string[][] = [[`project_type:${options.projectType}`]];
  if (options.loader) facets.push([`categories:${options.loader}`]);
  if (options.gameVersion) facets.push([`versions:${options.gameVersion}`]);

  const params = new URLSearchParams({
    query: options.query,
    limit: String(Math.min(options.limit ?? 20, 50)),
    facets: JSON.stringify(facets),
  });

  const res = await doFetch(`${API}/search?${params}`, {
    headers: { "user-agent": "mcpanel/0.1 (self-hosted minecraft panel)" },
  });
  if (!res.ok) throw new Error(`modrinth search failed: ${res.status}`);
  return parseSearch(await res.json());
}

/** Versions of one project matching a loader and game version. */
export async function projectVersions(options: {
  slug: string;
  loader?: string | null;
  gameVersion?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<ModVersion[]> {
  const doFetch = options.fetchImpl ?? fetch;
  const params = new URLSearchParams();
  if (options.loader) params.set("loaders", JSON.stringify([options.loader]));
  if (options.gameVersion) params.set("game_versions", JSON.stringify([options.gameVersion]));

  const query = params.toString();
  const res = await doFetch(`${API}/project/${encodeURIComponent(options.slug)}/version${query ? `?${query}` : ""}`, {
    headers: { "user-agent": "mcpanel/0.1 (self-hosted minecraft panel)" },
  });
  if (!res.ok) throw new Error(`modrinth versions failed: ${res.status}`);
  return parseVersions(await res.json());
}
