/**
 * Build the host as a release ships it: `apps/eta/out/host/`, or the directory given.
 *
 *   bun apps/eta/scripts/build-host.ts [out]
 *
 * One file, `eta-host` (`eta-host.exe` on Windows): the host (`apps/eta`) compiled with everything
 * it reads at run time inside it. `apps/eta/scripts/embed.ts` generates the entry that embeds them, and
 * `apps/eta/src/resources.ts` is how the host finds them:
 *
 *   migrations/     apps/eta/src/migrations
 *   web/            apps/client/dist/Eta, the page (built first: `bun run --cwd apps/client package:web`)
 *                   without its `.gz` copies, and THIRD_PARTY_NOTICES.md, written here next to it
 *   cpa/            CLIProxyAPI for this platform, and `cpa-launcher` next to it, both compressed
 *   daemon/         the manifest of the eta-daemon builds made with it: the version, and each
 *                   platform's file, hash and size
 *
 * and the worker threads' modules, each an entry of the compile beside the host's.
 *
 * The daemons themselves are not in the file (`apps/eta/src/machines/builds.ts`). A release builds
 * them once and publishes each beside the host, and its hosts are built with `ETA_DAEMON_DIST`
 * naming the directory that has their manifest (`apps/daemon/scripts/build.ts --all --assets`): a
 * machine then downloads its daemon from the release. Without it this is a host no release knows,
 * so the daemons are built here and laid out in `daemon/` beside the executable, which is where
 * such a host serves them from.
 *
 * The host is the same build as its daemons: it takes their version from their manifest
 * (`ETA_DAEMON_VERSION`, or what `apps/daemon/scripts/build.ts` makes of the commit) and the commit
 * from git, by `--define` (`apps/eta/src/version.ts`). `ETA_HOST_UPSTREAM` is the repository the
 * build takes its upgrades from (`apps/eta/src/upgrade/upstream.ts`): `release.yml` names its own,
 * which is how a fork's builds come to follow the fork.
 *
 * The cpajs platform packages are external to the bundle: their table names every platform, the
 * install has one, and the compiled host is handed its binary by path instead. `@cpajs/cpa-lite`
 * is `@cpajs/cpa`'s code, so its table names the full build's packages (`@cpajs/<platform>`) as
 * well as the lite ones it installs (`@cpajs/lite-<platform>`).
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { parseUpstream } from "@eta/releases";
import { $ } from "bun";
import { bunExecutable } from "./bun-executable";
import { writeEmbedded } from "./embed";
import { thirdPartyNotices } from "./notices";

const root = resolve(import.meta.dir, "../../..");
const app = join(root, "apps", "eta");
const out = resolve(process.argv[2] ?? join(app, "out", "host"));

const selectedWeb = process.env.ETA_WEB_DIR?.trim();
const web = selectedWeb
  ? resolve(root, selectedWeb)
  : join(root, "apps", "client", "dist", "Eta");
if (!existsSync(join(web, "index.html"))) {
  console.error(
    selectedWeb
      ? `no built frontend at ${web}: build ETA_WEB_DIR first`
      : `no built page at ${web}: run \`bun run --cwd apps/client package:web\` first`,
  );
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// With the page, so the one file carries its notices and the host serves them.
writeFileSync(join(web, "THIRD_PARTY_NOTICES.md"), thirdPartyNotices(root));

// The daemon for every platform it runs on: what this host keeps its machines at and installs new
// ones from (`apps/eta/src/machines/builds.ts`).
const released = process.env.ETA_DAEMON_DIST?.trim();
const daemons = released
  ? resolve(root, released)
  : join(root, "apps", "daemon", "out", "dist");
if (!released) await $`bun run --cwd ${join(root, "apps", "daemon")} build:all`;
const { version, builds } = JSON.parse(
  readFileSync(join(daemons, "manifest.json"), "utf8"),
) as { version: string; builds: Record<string, { asset?: unknown }> };
if (released) {
  // A host that sends machines to a release has to be able to name every file in it.
  const bare = Object.entries(builds)
    .filter(([, build]) => build.asset === undefined)
    .map(([platform]) => platform);
  const wanted = process.env.ETA_DAEMON_VERSION?.trim();
  if (bare.length > 0 || (wanted && wanted !== version)) {
    console.error(
      bare.length > 0
        ? `${daemons}/manifest.json names no release file for ${bare.join(", ")}: build the daemons with --assets`
        : `${daemons} holds the daemons of ${version}, not of ${wanted}`,
    );
    process.exit(1);
  }
} else {
  cpSync(daemons, join(out, "daemon"), { recursive: true });
}
const commit = (
  await $`git rev-parse --short=12 HEAD`.cwd(root).quiet().nothrow()
).stdout
  .toString()
  .trim();

// cpajs's own lookup, from where the host resolves it: the binary of the installed platform.
const server = (await import(
  Bun.resolveSync("@cpajs/cpa-lite/server", app)
)) as {
  resolveBinary: () => { path: string };
};
const cpa = server.resolveBinary().path;
const launcher = join(dirname(cpa), "cpa-launcher");

const entries = await writeEmbedded({
  out: join(app, "out", "embed"),
  web,
  daemonManifest: join(daemons, "manifest.json"),
  cpa: existsSync(launcher) ? [cpa, launcher] : [cpa],
});

const externals = [
  "darwin",
  "win32",
  "linux",
  "freebsd",
  "openbsd",
  "netbsd",
].flatMap((os) => [
  "--external",
  `@cpajs/${os}-*`,
  "--external",
  `@cpajs/lite-${os}-*`,
]);
const upstream = process.env.ETA_HOST_UPSTREAM?.trim();
const defines = [
  `ETA_HOST_VERSION=${JSON.stringify(version)}`,
  `ETA_HOST_COMMIT=${JSON.stringify(commit)}`,
  // Read now: a build that cannot upgrade would only find out in the field.
  ...(upstream
    ? [`ETA_HOST_UPSTREAM=${JSON.stringify(parseUpstream(upstream).api)}`]
    : []),
].flatMap((define) => ["--define", define]);
const outfile = process.platform === "win32" ? "eta-host.exe" : "eta-host";
// Minified whole: the host's own code is 28 MB as written and 16 MB like this. Whitespace and
// syntax alone leave 4.8 MB of that on the table, which is why identifiers go too. An error still
// says what it is, and where by line and column of this build's bundle, but a frame reads
// `at CVo (/$bunfs/root/eta-host:6468:22479)` where it read `at startHost`.
await $`${bunExecutable()} build --compile --minify --target=bun ${defines} ${externals} ${entries} --outfile ${join(out, outfile)}`;

console.log(`built the host ${version} in ${out}`);
