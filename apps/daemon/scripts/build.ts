/**
 * Build `eta-daemon`: one executable per platform, and a manifest the primary reads.
 *
 *   bun scripts/build.ts          this platform
 *   bun scripts/build.ts --all    every platform a daemon runs on (Linux and macOS, x64 and arm64)
 *   bun scripts/build.ts --all --assets    and each as a release publishes it, `<file>.gz`
 *
 * Writes `out/dist/eta-daemon-<platform>` and `out/dist/manifest.json`, and copies this platform's
 * build to `out/eta-daemon` (what `eta-daemon setup` is run from by hand). Every build carries the
 * same version (`--define ETA_DAEMON_VERSION`): `ETA_DAEMON_VERSION` from the environment, or the
 * commit, with a stamp when the tree has changes. The primary hands a daemon its build and
 * replaces a daemon that reports another version (`apps/eta/src/machines/builds.ts`).
 *
 * A released host does not carry the builds: a machine downloads its own from the release. Such a
 * file has to open on a bare Linux or macOS, which both have `gzip` and neither is sure to have
 * `xz` or `zstd`, so it is gzip: 46 MB of linux-x64's 111 (zstd -9 makes 41, xz 36). The manifest
 * names each as `asset`, with the hash and size of the file as published.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { $ } from "bun";

const PLATFORMS = [
  "linux-x64",
  "linux-arm64",
  "darwin-x64",
  "darwin-arm64",
] as const;

const root = resolve(import.meta.dir, "..");
const out = join(root, "out");
const dist = join(out, "dist");

async function versionOf(): Promise<string> {
  const given = process.env.ETA_DAEMON_VERSION?.trim();
  if (given !== undefined && given !== "") return given;
  const commit = (
    await $`git rev-parse --short=12 HEAD`.cwd(root).quiet().nothrow()
  ).stdout
    .toString()
    .trim();
  if (commit === "") return `dev.${Date.now().toString(36)}`;
  const dirty = (
    await $`git status --porcelain`.cwd(root).quiet().nothrow()
  ).stdout
    .toString()
    .trim();
  return dirty === "" ? commit : `${commit}-dirty.${Date.now().toString(36)}`;
}

const here = `${process.platform}-${process.arch}`;
const all = process.argv.includes("--all");
const targets = all ? [...PLATFORMS] : [here];
const version = await versionOf();

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const assets = process.argv.includes("--assets");
const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

interface Described {
  file: string;
  sha256: string;
  size: number;
}
const builds: Record<string, Described & { asset?: Described }> = {};
for (const platform of targets) {
  const file = `eta-daemon-${platform}${platform.startsWith("win32") ? ".exe" : ""}`;
  const target = `bun-${platform}`;
  // This bun, by path: the same one running the script.
  await $`${process.execPath} build --compile --target=${target} --define ETA_DAEMON_VERSION=${JSON.stringify(version)} src/main.ts --outfile ${join(dist, file)}`.cwd(
    root,
  );
  const bytes = readFileSync(join(dist, file));
  builds[platform] = {
    file,
    sha256: sha256Of(bytes),
    size: statSync(join(dist, file)).size,
  };
  if (assets) {
    // Past 6 gzip gains a third of a percent here, once per release.
    const packed = Bun.gzipSync(bytes, { level: 9 });
    writeFileSync(join(dist, `${file}.gz`), packed);
    builds[platform].asset = {
      file: `${file}.gz`,
      sha256: sha256Of(packed),
      size: packed.length,
    };
  }
}
writeFileSync(
  join(dist, "manifest.json"),
  `${JSON.stringify({ version, builds }, null, 2)}\n`,
);
if (builds[here] !== undefined)
  copyFileSync(join(dist, builds[here].file), join(out, "eta-daemon"));
console.log(`eta-daemon ${version}: ${Object.keys(builds).join(", ")}`);
