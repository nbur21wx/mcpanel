/**
 * Which Minecraft versions each server type can run, read from each project's
 * own API, and the Java runtime and loader build a given version needs.
 */

export interface GameVersion {
  id: string;
  /** A full release, as opposed to a snapshot or pre-release. */
  stable: boolean;
  /** Set when the image's default loader build does not exist for this version. */
  loaderBuild?: "latest" | "beta";
}

export interface ManifestEntry {
  id: string;
  type: string;
  url: string;
  releaseTime: string;
}

const MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const SOURCES = {
  PAPER: "https://fill.papermc.io/v3/projects/paper",
  FABRIC: "https://meta.fabricmc.net/v2/versions/game",
  QUILT: "https://meta.quiltmc.org/v3/versions/game",
  FORGE: "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json",
  NEOFORGE: "https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge",
} as const;
const QUILT_LOADERS = "https://meta.quiltmc.org/v3/versions/loader";

export type ServerType = "VANILLA" | keyof typeof SOURCES;

const CACHE_MS = 60 * 60 * 1000;
const cache = new Map<string, { at: number; body: Promise<unknown> }>();

function getJson(url: string): Promise<unknown> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
  const body = fetch(url, {
    headers: { "user-agent": "mcpanel/0.1 (self-hosted minecraft panel)" },
    signal: AbortSignal.timeout(10_000),
  }).then((res) => {
    if (!res.ok) throw new Error(`version list returned ${res.status}`);
    return res.json() as Promise<unknown>;
  });
  cache.set(url, { at: Date.now(), body });
  body.catch(() => cache.delete(url));
  return body;
}

const manifest = async () =>
  ((await getJson(MANIFEST)) as { versions: ManifestEntry[] }).versions;

/** `21.1.77` is Minecraft 1.21.1; from 2026 `26.1.0.5` is Minecraft 26.1. */
export function neoforgeGameVersion(build: string): string | null {
  // `+snapshot-1` builds target unreleased games, and `0.` ones are jokes.
  if (build.includes("+") || build.startsWith("0.")) return null;
  const [a, b, c] = build.split("-")[0]!.split(".").map(Number);
  if (a === undefined || b === undefined) return null;
  if (a < 26) return b === 0 ? `1.${a}` : `1.${a}.${b}`;
  return c ? `${a}.${b}.${c}` : `${a}.${b}`;
}

/** Filter Mojang's newest-first list down to what a server type supports. */
export function versionsFor(
  type: ServerType,
  entries: ManifestEntry[],
  source: unknown,
): GameVersion[] {
  const since = (id: string) => {
    const from = entries.find((e) => e.id === id)?.releaseTime ?? "";
    return entries.filter(
      (e) => (e.type === "release" || e.type === "snapshot") && e.releaseTime >= from,
    );
  };
  const pick = (
    list: ManifestEntry[],
    has: (id: string) => boolean,
    build?: (id: string) => GameVersion["loaderBuild"],
  ) =>
    list
      .filter((e) => has(e.id))
      .map((e) => {
        const loaderBuild = build?.(e.id);
        return { id: e.id, stable: e.type === "release", ...(loaderBuild && { loaderBuild }) };
      });

  switch (type) {
    case "VANILLA":
      // Mojang publishes no server download for anything older.
      return pick(since("1.2.5"), () => true);
    case "PAPER": {
      const ids = new Set(
        Object.values((source as { versions: Record<string, string[]> }).versions).flat(),
      );
      return pick(entries, (id) => ids.has(id));
    }
    case "FABRIC":
    case "QUILT": {
      const ids = new Set((source as Array<{ version: string }>).map((v) => v.version));
      return pick(entries, (id) => ids.has(id));
    }
    case "FORGE": {
      const { promos } = source as { promos: Record<string, string> };
      return pick(
        // Earlier Forge had no installer to automate.
        since("1.5.2"),
        (id) => `${id}-latest` in promos || `${id}-recommended` in promos,
        (id) => (`${id}-recommended` in promos ? undefined : "latest"),
      );
    }
    case "NEOFORGE": {
      const stable = new Map<string, boolean>();
      for (const build of (source as { versions: string[] }).versions) {
        const id = neoforgeGameVersion(build);
        if (id) stable.set(id, stable.get(id) || !/alpha|beta/.test(build));
      }
      return pick(
        entries,
        (id) => stable.has(id),
        (id) => (stable.get(id) ? undefined : "beta"),
      );
    }
  }
}

export async function listVersions(type: ServerType): Promise<GameVersion[]> {
  const [entries, source] = await Promise.all([
    manifest(),
    type === "VANILLA" ? null : getJson(SOURCES[type]),
  ]);
  return versionsFor(type, entries, source);
}

/** The `itzg/minecraft-server` Java tag that covers a required Java release. */
export function javaTag(major: number): 8 | 17 | 21 | 25 {
  if (major <= 8) return 8;
  if (major <= 17) return 17;
  return major <= 21 ? 21 : 25;
}

/** Used when Mojang cannot be reached: the Java each release line needs. */
export function guessJava(version: string): number {
  if (/^\d{2}\./.test(version)) return 25;
  const match = /^1\.(\d+)(?:\.(\d+))?/.exec(version);
  if (!match) return 21;
  const minor = Number(match[1]);
  if (minor <= 16) return 8;
  if (minor < 20 || (minor === 20 && Number(match[2] ?? 0) < 5)) return 17;
  return 21;
}

/**
 * The image installs Quilt's newest loader, betas included, and a beta has run
 * out of memory on 1.20.1. Name the newest release instead.
 */
export function stableLoader(loaders: Array<{ version: string }>): string | undefined {
  return loaders.find((l) => !l.version.includes("-"))?.version;
}

/** What the agent needs, beyond the version itself, to run it. */
export async function runtimeFor(
  type: ServerType,
  version: string,
): Promise<{ java: number; loaderBuild?: "latest" | "beta"; quiltLoader?: string }> {
  let java = guessJava(version);
  try {
    const entry = (await manifest()).find((e) => e.id === version);
    if (entry) {
      const detail = (await getJson(entry.url)) as { javaVersion?: { majorVersion: number } };
      java = detail.javaVersion?.majorVersion ?? java;
    }
  } catch {
    // Offline: the guess stands.
  }
  const listed = await listVersions(type).catch(() => []);
  const loaderBuild = listed.find((v) => v.id === version)?.loaderBuild;
  const quiltLoader =
    type === "QUILT"
      ? await getJson(QUILT_LOADERS).then(
          (list) => stableLoader(list as Array<{ version: string }>),
          () => undefined,
        )
      : undefined;
  return {
    java: javaTag(java),
    ...(loaderBuild && { loaderBuild }),
    ...(quiltLoader && { quiltLoader }),
  };
}
