/**
 * A released host and its daemons: it carries their manifest and none of the builds, and a machine
 * downloads its own from the host's release.
 *
 * The release here is a real HTTP server that keeps its files where `releaseAssetUrl` says any
 * server other than GitHub does, and counts who asked for what. The install script is run for
 * real, by `sh` in a home of its own, with a "daemon" that is a shell script writing down how it
 * was called.
 */
import type {
  DaemonServiceParams,
  MachineInstallView,
  MachineResults,
} from "@eta/client-contracts";
import type { DaemonBuilds } from "../src/machines/builds";
import type { SshRunner } from "../src/machines/install";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { enroll } from "@eta/daemon";
import { afterEach, describe, expect, it } from "vitest";
import { defaultBuilds } from "../src/machines/builds";
import { embedResources } from "../src/resources";
import { until } from "./support/client";
import { approve, machineView, startDaemon } from "./support/daemon";
import { tempDir } from "./support/host";
import { world } from "./support/world";

const PLATFORM = `${process.platform}-${process.arch}`;
const FILE = `eta-daemon-${PLATFORM}`;
/** A daemon that writes down how it was called, beside itself. */
const BUILD = `#!/bin/sh\necho "$@" >> "$(dirname "$0")/calls"\n`;
const PACKED = Bun.gzipSync(Buffer.from(BUILD));
const sha256 = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

const servers: { stop: (force: boolean) => unknown }[] = [];
afterEach(async () => {
  embedResources(undefined);
  for (const server of servers.splice(0)) await server.stop(true);
});

/** A release server with one release, `v2`, and the files given; `asked` is every path fetched. */
function release(
  files: Record<string, Uint8Array> = { [`${FILE}.gz`]: PACKED },
) {
  const asked: { path: string; authorization: string | null }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push({
        path: pathname,
        authorization: request.headers.get("authorization"),
      });
      const name = /^\/repos\/o\/r\/releases\/download\/v2\/(.+)$/.exec(
        pathname,
      )?.[1];
      const file = name === undefined ? undefined : files[name];
      return file === undefined
        ? new Response("Not Found", { status: 404 })
        : new Response(file);
    },
  });
  servers.push(server);
  return { upstream: `http://127.0.0.1:${server.port}/repos/o/r`, asked };
}

/** What a released host has: the manifest in its table, and nothing beside it. */
async function released(
  upstream: string,
  asset = { sha256: sha256(PACKED), size: PACKED.length },
): Promise<{ builds: DaemonBuilds; dataDir: string }> {
  const dir = await tempDir("eta-carried-");
  const dataDir = await tempDir("eta-data-");
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      version: "2",
      builds: {
        [PLATFORM]: {
          file: FILE,
          sha256: sha256(BUILD),
          size: BUILD.length,
          asset: { file: `${FILE}.gz`, ...asset },
        },
      },
    }),
  );
  embedResources({
    files: { "daemon/manifest.json": join(dir, "manifest.json") },
    digests: {},
  });
  const builds = defaultBuilds(dataDir, {
    upstream: () => upstream,
    beside: join(dir, "nothing-here"),
  });
  // The manifest has been read; the host a test starts next is one run from source.
  embedResources(undefined);
  return { builds, dataDir };
}

/** Run the install script a host gives for `code`, as a new machine would: its output and home. */
async function install(base: string, code: string) {
  const home = await tempDir("eta-machine-");
  const script = await (
    await fetch(`${base}/machines/install.sh?code=${code}`)
  ).text();
  const child = Bun.spawn(["sh"], {
    stdin: new Blob([script]),
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: home },
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { home, exit, stdout, stderr, daemon: join(home, ".eta", "bin") };
}

/**
 * A host that is a release and takes its releases from `upstream`, the way a person points one at
 * a fork: by the setting.
 */
async function releasedHost(
  upstream: string,
  options: { asset?: { sha256: string; size: number }; ssh?: SshRunner } = {},
) {
  const { builds, dataDir } = await released(upstream, options.asset);
  const w = await world({
    daemonBuilds: builds,
    ...(options.ssh === undefined ? {} : { ssh: options.ssh }),
  });
  await w.client.call("upgrade", "setUpstream", { upstream });
  return { w, dataDir };
}

async function codeFor(w: Awaited<ReturnType<typeof world>>) {
  const base = `http://127.0.0.1:${w.host.port}`;
  const { code } = (await w.client.call("machines", "enroll", {
    url: base,
  })) as MachineResults["enroll"];
  return { base, code };
}

describe("the daemon builds of a released host", () => {
  it("are files of its release, named by where it takes its upgrades and its own version", async () => {
    const { builds } = await released("0xfe-project/eta");
    expect(builds.version()).toBe("2");
    expect(builds.get(PLATFORM)).toMatchObject({
      sha256: sha256(BUILD),
      size: BUILD.length,
      asset: {
        url: `https://github.com/0xfe-project/eta/releases/download/v2/${FILE}.gz`,
        sha256: sha256(PACKED),
        size: PACKED.length,
      },
    });
    expect(builds.get("plan9-mips")).toBeUndefined();
    expect(builds.missing("plan9-mips")).toBe(
      "release v2 of 0xfe-project/eta has no daemon for plan9-mips",
    );
  });

  it("follow another upstream as soon as one is named", async () => {
    const { builds } = await released("0xfe-project/eta");
    builds.follow(() => "https://ghe.example/api/v3/repos/me/fork");
    expect(builds.get(PLATFORM)?.asset?.url).toBe(
      `https://ghe.example/me/fork/releases/download/v2/${FILE}.gz`,
    );
    builds.follow(() => "not a repository");
    expect(builds.get(PLATFORM)).toBeUndefined();
    expect(builds.missing(PLATFORM)).toMatch(/not a repository/);
  });

  it("are the ones beside the executable when those were made with it, and only then", async () => {
    const beside = await tempDir("eta-beside-");
    const manifest = (version: string) =>
      JSON.stringify({
        version,
        builds: { [PLATFORM]: { file: FILE, sha256: "0", size: 1 } },
      });
    const dir = await tempDir("eta-carried-");
    writeFileSync(join(dir, "manifest.json"), manifest("abc123"));
    embedResources({
      files: { "daemon/manifest.json": join(dir, "manifest.json") },
      digests: {},
    });
    const dataDir = await tempDir("eta-data-");

    writeFileSync(join(beside, "manifest.json"), manifest("abc123"));
    const local = defaultBuilds(dataDir, { beside }).get(PLATFORM);
    expect(local?.asset).toBeUndefined();
    expect(await local?.path()).toBe(join(beside, FILE));

    // What an upgrade leaves behind: the directory of the build before it.
    writeFileSync(join(beside, "manifest.json"), manifest("older"));
    const builds = defaultBuilds(dataDir, { beside });
    expect(builds.version()).toBe("abc123");
    expect(builds.get(PLATFORM)).toBeUndefined();
    expect(builds.missing(PLATFORM)).toMatch(/abc123.*built outside a release/);
  });
});

describe.skipIf(process.platform === "win32")(
  "the install script of a released host",
  () => {
    it("has the machine download the daemon from the release, check it and install it", async () => {
      const { upstream, asked } = release();
      const { w } = await releasedHost(upstream);
      const { base, code } = await codeFor(w);

      const done = await install(base, code);
      expect(done.stderr).toBe("");
      expect(done.exit).toBe(0);
      expect(done.stdout).toContain(
        `Downloading eta-daemon from ${upstream}/releases/download/v2/${FILE}.gz`,
      );
      expect(readFileSync(join(done.daemon, "eta-daemon"), "utf8")).toBe(BUILD);
      expect(readFileSync(join(done.daemon, "calls"), "utf8")).toBe(
        `setup ${base} ${code} --no-wait\ninstall-service\n`,
      );
      // The machine asked the release, with nothing of the host's on the request.
      expect(asked).toEqual([
        {
          path: `/repos/o/r/releases/download/v2/${FILE}.gz`,
          authorization: null,
        },
      ]);
    });

    it("names the other repository once the host is set to follow one", async () => {
      const w = await world({
        daemonBuilds: (await released("0xfe-project/eta")).builds,
      });
      const { base, code } = await codeFor(w);
      const script = async () =>
        await (await fetch(`${base}/machines/install.sh?code=${code}`)).text();
      expect(await script()).toContain(
        `url='https://github.com/0xfe-project/eta/releases/download/v2/${FILE}.gz'`,
      );
      await w.client.call("upgrade", "setUpstream", { upstream: "me/fork" });
      expect(await script()).toContain(
        `url='https://github.com/me/fork/releases/download/v2/${FILE}.gz'`,
      );
    });

    it("stops at a file that is not the one the host was built with, and installs nothing", async () => {
      const { upstream } = release();
      const { w } = await releasedHost(upstream, {
        asset: { sha256: "0".repeat(64), size: PACKED.length },
      });
      const { base, code } = await codeFor(w);
      const done = await install(base, code);
      expect(done.exit).toBe(1);
      expect(done.stderr).toContain(
        `from ${upstream}/releases/download/v2/${FILE}.gz is not the daemon of this eta host (sha256 ${sha256(PACKED)}, expected ${"0".repeat(64)}). Nothing was installed.`,
      );
      expect(existsSync(join(done.daemon, "eta-daemon"))).toBe(false);
      expect(existsSync(join(done.daemon, "eta-daemon.part.gz"))).toBe(false);
    });

    it("says which machine could not download which address when the release has no such file", async () => {
      const { upstream } = release({});
      const { w } = await releasedHost(upstream);
      const { base, code } = await codeFor(w);
      const done = await install(base, code);
      expect(done.exit).toBe(1);
      expect(done.stderr).toMatch(/curl: \(22\).*404/);
      expect(done.stderr).toMatch(
        new RegExp(
          `eta: \\S+ could not download ${upstream}/releases/download/v2/${FILE}.gz`,
        ),
      );
      expect(existsSync(join(done.daemon, "eta-daemon"))).toBe(false);
    });
  },
);

describe("a daemon on another build than a released host's", () => {
  it("is told the release's file, to fetch itself", async () => {
    const { upstream } = release();
    const { w } = await releasedHost(upstream);
    const asked: DaemonServiceParams["upgrade"][] = [];
    const daemon = await startDaemon(w.host, w.client, {
      node: {
        version: "1",
        install: "service",
        upgrade: async (wanted: DaemonServiceParams["upgrade"]) => {
          asked.push(wanted);
          return { ok: false, reason: "cannot reach it" };
        },
      },
    });
    await approve(w.client, daemon);
    expect(asked).toEqual([
      {
        version: "2",
        sha256: sha256(BUILD),
        asset: {
          url: `${upstream}/releases/download/v2/${FILE}.gz`,
          sha256: sha256(PACKED),
          size: PACKED.length,
        },
      },
    ]);
    expect(machineView(w.client, daemon.machineId)?.updateError).toBe(
      "cannot reach it",
    );
  });

  it("that is too old to be told an address still gets the build from the host, which fetches it once", async () => {
    const { upstream, asked } = release();
    const { w, dataDir } = await releasedHost(upstream);
    const daemon = await startDaemon(w.host, w.client);
    await approve(w.client, daemon);
    const fetchBuild = async () =>
      await fetch(
        `http://127.0.0.1:${w.host.port}/machines/daemon/${PLATFORM}`,
        {
          headers: {
            authorization: `Bearer ${daemon.identity.machineId}.${daemon.identity.secret}`,
          },
        },
      );
    expect(await (await fetchBuild()).text()).toBe(BUILD);
    expect(await (await fetchBuild()).text()).toBe(BUILD);
    expect(asked).toHaveLength(1);
    expect(
      readFileSync(join(dataDir, "unpacked", "daemon-2", FILE), "utf8"),
    ).toBe(BUILD);
  });

  it("that asks the host is told why, when the host cannot fetch the build either", async () => {
    const { upstream } = release({});
    const { w } = await releasedHost(upstream);
    const daemon = await startDaemon(w.host, w.client, {
      node: {
        version: "1",
        install: "service",
        // An old daemon: it knows nothing of `asset` and asks the host.
        upgrade: async () => {
          const response = await fetch(
            `http://127.0.0.1:${w.host.port}/machines/daemon/${PLATFORM}`,
            {
              headers: {
                authorization: `Bearer ${daemon.identity.machineId}.${daemon.identity.secret}`,
              },
            },
          );
          return {
            ok: false,
            reason: `the primary has no build for ${PLATFORM} (${response.status})`,
          };
        },
      },
    });
    await approve(w.client, daemon);
    expect(machineView(w.client, daemon.machineId)?.updateError).toBe(
      `this host could not fetch ${upstream}/releases/download/v2/${FILE}.gz: it answered 404`,
    );
  });
});

describe.skipIf(process.platform === "win32")(
  "installing over SSH from a released host",
  () => {
    it("has the computer download the daemon itself, and sends it nothing", async () => {
      const { upstream } = release();
      const scripts: string[] = [];
      const inputs: (Blob | undefined)[] = [];
      const remoteDir = await tempDir("eta-remote-daemon-");
      const ssh: SshRunner = async (_host, script, input) => {
        scripts.push(script);
        inputs.push(input);
        if (script.startsWith("uname")) {
          const [os, arch] = PLATFORM.split("-");
          return {
            code: 0,
            stdout: `${os === "darwin" ? "Darwin" : "Linux"}\n${arch === "arm64" ? "aarch64" : "x86_64"}\n`,
            stderr: "",
          };
        }
        const setup = /setup '([^']+)' '([^']+)' --no-wait/.exec(script);
        if (setup !== null)
          await enroll({ dataDir: remoteDir, url: setup[1]!, code: setup[2]! });
        return { code: 0, stdout: "", stderr: "" };
      };
      const { w } = await releasedHost(upstream, { ssh });
      w.client.subscribe("machines");
      const { installId } = (await w.client.call("machines", "install", {
        host: "me@laptop",
        url: `http://127.0.0.1:${w.host.port}`,
      })) as MachineResults["install"];
      const installOf = () =>
        (
          w.client.section("machines", "installs") as
            | MachineInstallView[]
            | undefined
        )?.find((one) => one.id === installId);
      await until(() => installOf()?.step === "done", 10_000);
      expect(inputs.every((input) => input === undefined)).toBe(true);
      const download = scripts.find((script) => script.includes("curl"));
      expect(download).toContain(
        `url='${upstream}/releases/download/v2/${FILE}.gz'`,
      );
      expect(download).toContain(`sha256='${sha256(PACKED)}'`);
    });
  },
);
