/**
 * The daemon builds of this primary, one per platform.
 *
 * A daemon is part of the primary it serves: every primary has one version of it
 * (`apps/daemon/scripts/build.ts` writes the builds with a `manifest.json`), a daemon reporting
 * any other version is replaced (`hub.ts`), and the same builds are what a new machine is installed
 * from (`install.ts`, `install-script.ts`). Where the files are depends on the host:
 *
 * - Run from source they are the checkout's `apps/daemon/out/dist`: the manifest is read again when
 *   it changes on disk, so a rebuild under a running host is noticed. No manifest means no builds:
 *   daemons are left as they are.
 * - A host built from a checkout (`bun run host:install`) has them in `daemon/` beside its
 *   executable, as `apps/eta/scripts/build-host.ts` laid them out. No release has its version.
 * - A released host carries only the manifest. The builds are files of its own release, gzipped
 *   (`eta-daemon-<platform>.gz`), and a machine downloads its own: the address comes from where
 *   the host takes its upgrades (`@eta/releases`, `releaseAssetUrl`), the tag of the host's version
 *   and the file's name, and goes out with the file's hash for the machine to check.
 *
 * In the first two the host hands the file out itself (`path`). A released host does that only for
 * a daemon too old to be told an address: it fetches the release's file once, checks it, and keeps
 * the executable under `<dataDir>/unpacked/daemon-<version>/`.
 */
import type { DaemonAsset } from "@eta/client-contracts";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import {
  chooseUpstream,
  parseUpstream,
  releaseAssetUrl,
  upstreamLabel,
} from "@eta/releases";
import { embeddedFiles, resource } from "../resources";

export interface DaemonBuild {
  version: string;
  platform: string;
  /** The executable on this host's disk, fetched first when the host does not have it. */
  path: () => Promise<string>;
  /** Of the executable. */
  sha256: string;
  size: number;
  /** The release's file of it, when a machine is to download its own. */
  asset?: DaemonAsset | undefined;
}

interface Described {
  file: string;
  sha256: string;
  size: number;
}

type ManifestEntry = Described & { asset?: Described | undefined };

interface Manifest {
  version: string;
  builds: Record<string, ManifestEntry>;
}

/** Where a set of builds comes from: a directory, or the host's release. */
interface BuildSource {
  manifest: () => Manifest | undefined;
  path: (entry: ManifestEntry, version: string) => Promise<string>;
  /** Where a machine downloads the build itself; throws when it cannot be said. */
  asset?: (entry: ManifestEntry, version: string) => DaemonAsset;
  /** Why there is no build for a platform, for a person. */
  missing: (platform: string) => string;
}

/** What a manifest's text says, when it says it. */
function parseManifest(text: string): Manifest | undefined {
  try {
    const value = JSON.parse(text) as Partial<Manifest>;
    return typeof value.version === "string" &&
      typeof value.builds === "object" &&
      value.builds !== null
      ? { version: value.version, builds: value.builds }
      : undefined;
  } catch {
    return undefined;
  }
}

const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

function directorySource(dir: string): BuildSource {
  let read: { mtime: number; manifest: Manifest | undefined } | undefined;
  return {
    manifest: () => {
      const path = join(dir, "manifest.json");
      let mtime: number;
      try {
        mtime = statSync(path).mtimeMs;
      } catch {
        read = undefined;
        return undefined;
      }
      if (read?.mtime === mtime) return read.manifest;
      let manifest: Manifest | undefined;
      try {
        manifest = parseManifest(readFileSync(path, "utf8"));
      } catch {
        manifest = undefined;
      }
      read = { mtime, manifest };
      return manifest;
    },
    path: ({ file }) => Promise.resolve(join(dir, file)),
    missing: (platform) =>
      `this primary has no daemon build for ${platform} in ${dir}; build them with \`bun run --cwd apps/daemon build:all\``,
  };
}

/** The directories under `<dataDir>/unpacked` that hold daemons, except `keep`. */
function sweepUnpacked(dataDir: string, keep?: string): void {
  const root = join(dataDir, "unpacked");
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith("daemon-") && entry !== keep)
      rmSync(join(root, entry), { recursive: true, force: true });
  }
}

/** Where `build-host.ts` lays the builds out for a host that is not a release. */
const besideExecutable = (): string =>
  join(dirname(process.execPath), "daemon");

/** How long the host waits for a release's file, for a daemon that cannot fetch its own. */
const FETCH_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The builds of a released host: the manifest it carries, and its release's files. `upstream` is
 * read each time, so an address follows the setting as soon as it is saved.
 */
function releaseSource(
  dataDir: string,
  upstream: () => string,
  fetcher: typeof fetch,
): BuildSource {
  let manifest: Manifest | undefined;
  const fetching = new Map<string, Promise<string>>();
  const assetOf = (
    { asset }: ManifestEntry,
    version: string,
  ): DaemonAsset | undefined =>
    asset === undefined
      ? undefined
      : {
          url: releaseAssetUrl(
            parseUpstream(upstream()),
            `v${version}`,
            asset.file,
          ),
          sha256: asset.sha256,
          size: asset.size,
        };

  const notReleased = (version: string): string =>
    `this host (${version}) was built outside a release and has no daemon builds beside it (${besideExecutable()})`;

  async function fetched(
    entry: ManifestEntry,
    version: string,
  ): Promise<string> {
    const dir = join(dataDir, "unpacked", `daemon-${version}`);
    const target = join(dir, entry.file);
    try {
      if (statSync(target).size === entry.size) return target;
    } catch {
      // Not there yet.
    }
    const asset = assetOf(entry, version);
    if (asset === undefined) throw new Error(notReleased(version));
    let response: Response;
    try {
      response = await fetcher(asset.url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(
        `this host could not fetch ${asset.url}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok)
      throw new Error(
        `this host could not fetch ${asset.url}: it answered ${response.status}`,
      );
    const packed = new Uint8Array(await response.arrayBuffer());
    const got = sha256Of(packed);
    if (got !== asset.sha256)
      throw new Error(
        `${asset.url} is not the file this host was built with (sha256 ${got}, not ${asset.sha256})`,
      );
    const bytes = await promisify(gunzip)(packed);
    if (sha256Of(bytes) !== entry.sha256)
      throw new Error(`${asset.url} does not unpack to ${entry.file}`);
    mkdirSync(dir, { recursive: true });
    sweepUnpacked(dataDir, `daemon-${version}`);
    const part = join(
      dir,
      `.${entry.file}.${process.pid}.${randomBytes(4).toString("hex")}.part`,
    );
    try {
      writeFileSync(part, bytes, { mode: 0o755 });
      chmodSync(part, 0o755);
      renameSync(part, target);
    } catch (error) {
      rmSync(part, { force: true });
      throw error;
    }
    return target;
  }

  return {
    manifest: () =>
      (manifest ??= parseManifest(
        readFileSync(resource("daemon/manifest.json"), "utf8"),
      )),
    path: (entry, version) => {
      const key = `${version}\0${entry.file}`;
      let running = fetching.get(key);
      if (running === undefined) {
        running = fetched(entry, version).finally(() => fetching.delete(key));
        fetching.set(key, running);
      }
      return running;
    },
    asset: (entry, version) => {
      const asset = assetOf(entry, version);
      if (asset === undefined) throw new Error(notReleased(version));
      return asset;
    },
    missing: (platform) =>
      `release v${manifest?.version ?? "?"} of ${upstreamLabel(upstream())} has no daemon for ${platform}`,
  };
}

/** The builds in a directory. */
export const buildsIn = (dir: string): DaemonBuilds =>
  new DaemonBuilds(directorySource(dir));

export interface DefaultBuildsOptions {
  /** Where this host takes its releases from, as `parseUpstream` reads it; asked every time. */
  upstream?: () => string;
  fetch?: typeof fetch;
  /** The directory beside the executable, for a test. */
  beside?: string;
}

/** The builds of this host: the checkout's, the ones beside it, or its release's. */
export function defaultBuilds(
  dataDir: string,
  options: DefaultBuildsOptions = {},
): DaemonBuilds {
  if (embeddedFiles("daemon") === undefined)
    return buildsIn(
      fileURLToPath(new URL("../../../daemon/out/dist", import.meta.url)),
    );
  let upstream = options.upstream ?? (() => chooseUpstream({}).text);
  const release = releaseSource(
    dataDir,
    () => upstream(),
    options.fetch ?? fetch,
  );
  // Only the builds made with this host: an upgrade replaces the executable and leaves the
  // directory of the build before it.
  const beside = options.beside ?? besideExecutable();
  const local = directorySource(beside);
  const mine =
    existsSync(beside) &&
    local.manifest()?.version === release.manifest()?.version;
  // An older host unpacked the builds it carried, and nothing reads those again.
  sweepUnpacked(
    dataDir,
    mine ? undefined : `daemon-${release.manifest()?.version ?? ""}`,
  );
  return new DaemonBuilds(mine ? local : release, (from) => {
    upstream = from;
  });
}

export class DaemonBuilds {
  readonly #source: BuildSource;
  readonly #follow: ((upstream: () => string) => void) | undefined;

  constructor(source: BuildSource, follow?: (upstream: () => string) => void) {
    this.#source = source;
    this.#follow = follow;
  }

  /**
   * Take the address of a release's files from here on: the host's saved setting, which is only
   * readable once its database is open. Builds on this host's own disk have no use for it.
   */
  follow(upstream: () => string): void {
    this.#follow?.(upstream);
  }

  /** The version every daemon should be; undefined when there are no builds. */
  version(): string | undefined {
    return this.#source.manifest()?.version;
  }

  /** The build for one platform, when there is one; `missing` says why there is not. */
  get(platform: string): DaemonBuild | undefined {
    const found = this.#find(platform);
    return "missing" in found ? undefined : found;
  }

  /** Why `get` has nothing for a platform, for a person. */
  missing(platform: string): string {
    const found = this.#find(platform);
    return "missing" in found
      ? found.missing
      : `there is a daemon build for ${platform}`;
  }

  #find(platform: string): DaemonBuild | { missing: string } {
    const manifest = this.#source.manifest();
    const entry = manifest?.builds[platform];
    if (manifest === undefined || entry === undefined)
      return { missing: this.#source.missing(platform) };
    const { version } = manifest;
    try {
      return {
        version,
        platform,
        path: () => this.#source.path(entry, version),
        sha256: entry.sha256,
        size: entry.size,
        asset: this.#source.asset?.(entry, version),
      };
    } catch (error) {
      return {
        missing: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
