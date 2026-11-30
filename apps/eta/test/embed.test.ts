/**
 * The generated table, and what it comes to in a real `bun build --compile` executable: hashed
 * names resolved through the table, files that can be read, and an unpack that holds with several
 * processes on one data directory.
 */
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import {
  compressed,
  digestOf,
  embeddedModule,
  filesIn,
  writeEmbedded,
} from "../scripts/embed";
import { tempDir } from "./support/host";

const RESOURCES = resolve(import.meta.dirname, "../src/resources.ts");

/** A tree with a page, a stray `.env` and one in a dot directory. */
async function web(): Promise<string> {
  const dir = await tempDir("eta-web-");
  mkdirSync(join(dir, "assets"));
  mkdirSync(join(dir, ".cache"));
  writeFileSync(join(dir, "index.html"), "<title>eta</title>");
  writeFileSync(join(dir, "BUILD"), "b1");
  writeFileSync(join(dir, "assets", "app-abc.js"), "console.log(1)");
  writeFileSync(join(dir, ".env"), "SECRET=1");
  writeFileSync(join(dir, ".cache", "token"), "SECRET=2");
  return dir;
}

describe("the generated table", () => {
  it("names every file by its path in the tree, and leaves dotfiles out", async () => {
    const dir = await web();
    const names = filesIn(dir, "web").map(({ name }) => name);
    expect(names.sort()).toEqual([
      "web/BUILD",
      "web/assets/app-abc.js",
      "web/index.html",
    ]);
  });

  it("gives a digest that follows the content and not the order", async () => {
    const dir = await tempDir();
    writeFileSync(join(dir, "a"), "one");
    writeFileSync(join(dir, "b"), "two");
    const a = { name: "x/a", path: join(dir, "a") };
    const b = { name: "x/b", path: join(dir, "b") };
    const digest = digestOf([a, b]);
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    expect(digestOf([b, a])).toBe(digest);
    writeFileSync(join(dir, "b"), "three");
    expect(digestOf([a, b])).not.toBe(digest);
  });

  it("embeds the daemons' manifest and none of the builds", async () => {
    const out = join(await tempDir(), "embed");
    const daemons = await tempDir("eta-builds-");
    writeFileSync(join(daemons, "eta-daemon-linux-x64"), "daemon");
    writeFileSync(join(daemons, "eta-daemon-linux-x64.gz"), "packed");
    writeFileSync(join(daemons, "manifest.json"), '{"version":"v1"}');
    const cpa = join(await tempDir(), "cli-proxy-api");
    writeFileSync(cpa, "cpa");

    const page = await web();
    // What the web build writes for a file worth compressing, and a file that only ends in .gz.
    for (const name of ["app.js", "app.js.gz", "app.js.br", "data.gz"])
      writeFileSync(join(page, name), name);

    const [entry, ...workers] = await writeEmbedded({
      out,
      web: page,
      daemonManifest: join(daemons, "manifest.json"),
      cpa: [cpa],
    });

    const text = readFileSync(join(out, "embedded.ts"), "utf8");
    expect(text).toContain('"migrations/0001-agents.sql"');
    expect(text).toContain('"web/index.html"');
    // The page without the gzip copies the host can make itself.
    expect(text).toContain('"web/app.js"');
    expect(text).toContain('"web/app.js.br"');
    expect(text).not.toContain('"web/app.js.gz"');
    expect(text).toContain('"web/data.gz"');
    // CLIProxyAPI compressed, with what it has to unpack to.
    expect(text).not.toContain('"cpa/cli-proxy-api"');
    const packed = /import (file\d+) from "([^"]+)" with \{ type: "file" \};/g;
    const paths = Object.fromEntries(
      [...text.matchAll(packed)].map((match) => [match[1], match[2]]),
    );
    const variable = /"cpa\/cli-proxy-api\.zst": (file\d+),/.exec(text)?.[1];
    expect(
      Bun.zstdDecompressSync(
        readFileSync(JSON.parse(`"${paths[variable ?? ""]}"`) as string),
      ).toString(),
    ).toBe("cpa");
    expect(text).toContain(
      `"cpa/cli-proxy-api.zst":{"size":3,"sha256":"${createHash("sha256").update("cpa").digest("hex")}"}`,
    );
    expect(text).toContain('"daemon/manifest.json"');
    expect(text).not.toContain("eta-daemon-linux-x64");
    expect(text).not.toContain("/.env");
    expect(text).not.toContain("/.cache/token");

    // Each worker an entry beside the host's, which the table finds relative to the host.
    expect(workers.map((path) => path.split(/[\\/]/).at(-1))).toEqual([
      "extract-worker.ts",
    ]);
    expect(text).toContain(
      '"extract": new URL("./extract-worker.ts", import.meta.url).href',
    );

    // The table before the host: this order is what makes it visible to the host's modules.
    const generated = readFileSync(entry!, "utf8").replaceAll("\\\\", "/");
    expect(generated.indexOf("embedded.ts")).toBeLessThan(
      generated.indexOf("src/main.ts"),
    );
    // A Windows service's process loads none of the host.
    expect(generated.indexOf("windows-shell.ts")).toBeLessThan(
      generated.indexOf("src/main.ts"),
    );
  });
});

describe("a compiled executable", () => {
  /**
   * Compile a program that reports what `resources.ts` says from inside the executable. It unpacks
   * `tool/run` and a compressed file when given a data directory.
   */
  async function compiled(): Promise<string> {
    const dir = await tempDir("eta-compile-");
    const page = await web();
    const tool = join(dir, "run");
    writeFileSync(tool, "#!/bin/sh\necho ran\n");
    const big = "daemon build\n".repeat(200_000);
    const plain = join(dir, "build");
    writeFileSync(plain, big);
    const files = [
      ...filesIn(page, "web"),
      { name: "tool/run", path: tool },
      // Compressed as the build compresses CLIProxyAPI: the table says what it unpacks to.
      await compressed(plain, "tool", join(dir, "zst")),
    ];
    writeFileSync(
      join(dir, "embedded.ts"),
      embeddedModule(files, { tool: "cafe" }, RESOURCES),
    );
    writeFileSync(
      join(dir, "entry.ts"),
      `import "./embedded.ts";
import { readFileSync } from "node:fs";
import { embeddedFiles, resource, resourceNames, unpack } from ${JSON.stringify(RESOURCES)};
const dataDir = process.argv[2];
console.log(JSON.stringify({
  names: resourceNames("web"),
  index: resource("web/index.html"),
  read: readFileSync(resource("web/index.html"), "utf8"),
  file: await Bun.file(resource("web/BUILD")).text(),
  web: Object.keys(embeddedFiles("web") ?? {}),
  run: dataDir === undefined ? undefined : await unpack(dataDir, "tool/run"),
  build: dataDir === undefined ? undefined : await unpack(dataDir, "tool/build.zst"),
}));
`,
    );
    const outfile = join(dir, "program");
    const build = Bun.spawnSync(
      [
        process.execPath,
        "build",
        "--compile",
        "--target=bun",
        join(dir, "entry.ts"),
        "--outfile",
        outfile,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(build.stderr.toString()).toBe("");
    expect(build.exitCode).toBe(0);
    return outfile;
  }

  it("finds its files by their original names, and they read back", async () => {
    const program = await compiled();
    // Run from another directory, with nothing beside it to find.
    const run = Bun.spawnSync([program], { cwd: await tempDir() });
    const report = JSON.parse(run.stdout.toString()) as {
      names: string[];
      index: string;
      read: string;
      file: string;
      web: string[];
    };
    expect(report.names).toEqual([
      "web/BUILD",
      "web/assets/app-abc.js",
      "web/index.html",
    ]);
    expect(report.index).toMatch(
      process.platform === "win32"
        ? /^[A-Z]:\/~BUN\/root\/index-[^/]+\.html$/i
        : /^\/\$bunfs\/root\/index-[^/]+\.html$/,
    );
    expect(report.read).toBe("<title>eta</title>");
    expect(report.file).toBe("b1");
    expect(report.web).toEqual(["BUILD", "assets/app-abc.js", "index.html"]);
  }, 60_000);

  it("unpacks whole files with several processes starting at once", async () => {
    const program = await compiled();
    const dataDir = await tempDir("eta-data-");
    const runs = Array.from({ length: 6 }, () =>
      Bun.spawn([program, dataDir], { stdout: "pipe", stderr: "pipe" }),
    );
    const reports = await Promise.all(
      runs.map(async (run) => {
        const [stdout, stderr, code] = await Promise.all([
          new Response(run.stdout).text(),
          new Response(run.stderr).text(),
          run.exited,
        ]);
        expect(stderr).toBe("");
        expect(code).toBe(0);
        return JSON.parse(stdout) as { run: string; build: string };
      }),
    );
    const dir = join(dataDir, "unpacked", "tool-cafe");
    for (const report of reports) {
      expect(report.run).toBe(join(dir, "run"));
      expect(report.build).toBe(join(dir, "build"));
    }
    expect(readdirSync(dir).sort()).toEqual(["build", "run"]);
    expect(readFileSync(join(dir, "build"), "utf8")).toBe(
      "daemon build\n".repeat(200_000),
    );
    // The next start finds the compressed file already unpacked and does not write it again.
    const written = statSync(join(dir, "build")).ino;
    expect(Bun.spawnSync([program, dataDir]).exitCode).toBe(0);
    expect(statSync(join(dir, "build")).ino).toBe(written);
    if (process.platform !== "win32") {
      // Windows NTFS has no POSIX executable bit and cannot spawn extensionless #!/bin/sh scripts.
      expect(statSync(join(dir, "run")).mode & 0o777).toBe(0o755);
      expect(Bun.spawnSync([join(dir, "run")]).stdout.toString()).toBe("ran\n");
    } else {
      expect(readFileSync(join(dir, "run"), "utf8")).toContain("echo ran");
    }
  }, 60_000);
});
