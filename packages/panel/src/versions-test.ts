/** Version filtering and Java selection, on fixed data: no network. */
import {
  guessJava,
  javaTag,
  neoforgeGameVersion,
  stableLoader,
  versionsFor,
  type ManifestEntry,
} from "./versions.js";

let failures = 0;
const check = (label: string, actual: unknown, expected: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(ok ? `  ok    ${label}` : `  FAIL  ${label}: ${JSON.stringify(actual)}`);
};

const entry = (id: string, type: string, releaseTime: string): ManifestEntry => ({
  id, type, releaseTime, url: "",
});
const entries = [
  entry("26.1", "release", "2026-03-01"),
  entry("26.1-rc-1", "snapshot", "2026-02-20"),
  entry("1.21.1", "release", "2024-08-01"),
  entry("1.5.2", "release", "2013-05-01"),
  entry("1.2.5", "release", "2012-04-01"),
  entry("1.1", "release", "2012-01-01"),
  entry("b1.7.3", "old_beta", "2011-07-01"),
];
const ids = (list: Array<{ id: string }>) => list.map((v) => v.id);

console.log("version catalog test");
check("vanilla starts at 1.2.5", ids(versionsFor("VANILLA", entries, null)),
  ["26.1", "26.1-rc-1", "1.21.1", "1.5.2", "1.2.5"]);
check("snapshots are marked unstable", versionsFor("VANILLA", entries, null)[1]?.stable, false);
check("paper keeps Mojang's order", ids(versionsFor("PAPER", entries, {
  versions: { "1.21": ["1.21.1"], "26.1": ["26.1", "26.1-rc-1"] },
})), ["26.1", "26.1-rc-1", "1.21.1"]);
check("forge asks for latest without a recommended build", versionsFor("FORGE", entries, {
  promos: { "26.1-latest": "1", "1.21.1-recommended": "2", "1.1-latest": "3" },
}), [{ id: "26.1", stable: true, loaderBuild: "latest" }, { id: "1.21.1", stable: true }]);
check("neoforge asks for beta when that is all there is", versionsFor("NEOFORGE", entries, {
  versions: ["21.1.5", "26.1.0.1-beta", "26.1.0.0-alpha.1+snapshot-1"],
}), [{ id: "26.1", stable: true, loaderBuild: "beta" }, { id: "1.21.1", stable: true }]);
check("neoforge version mapping", ["21.0.5", "21.11.2-beta", "26.1.2.7", "0.25w14craftmine.3"]
  .map(neoforgeGameVersion), ["1.21", "1.21.11", "26.1.2", null]);
check("quilt skips beta loaders",
  stableLoader([{ version: "0.31.0-beta.6" }, { version: "0.30.2" }]), "0.30.2");
check("java tags", [8, 16, 17, 21, 25].map(javaTag), [8, 17, 17, 21, 25]);
check("offline java guess", ["1.8.9", "1.18.2", "1.20.4", "1.20.5", "26.4"].map(guessJava),
  [8, 17, 17, 21, 25]);

console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
