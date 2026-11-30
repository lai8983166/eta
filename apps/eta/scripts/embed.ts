/**
 * Generate the entries a compiled host is built from: `apps/eta/scripts/build-host.ts` calls
 * `writeEmbedded` and compiles the `main.ts` it writes, with the workers beside it.
 *
 * In `apps/eta/out/embed` (not in git, and nothing run from source reads them):
 * `embedded.ts` imports every file with `{ type: "file" }` and hands `resources.ts` the table of
 * original names; `main.ts` imports that, then the host. They are two because a module's body runs
 * after everything it imports: the table has to be in place before the host's modules run.
 *
 * A worker thread runs a module of its own, which a file import cannot give it: what it imports
 * has to be bundled. So each worker is one more entry of the same compile (`extract-worker.ts`,
 * which imports the library's), beside `main.ts`, and the table says where it is in the
 * executable. Bun puts an entry at its path from the entries' common directory, which is this
 * one, and the host's own module at that directory's root too: `./extract-worker.ts` from the
 * host's `import.meta.url` (`/$bunfs/root/…`, `B:/~BUN/root/…` on Windows). A worker the library
 * looks for on its own is not there (`@searxng-js/sex-page` assumes its own repository's layout).
 *
 * What is embedded is named here, directory by directory, so nothing else on this computer can
 * end up in the executable; within them, dotfiles (a stray `.env`) stay out.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";

/** The directories whose files are unpacked; `resources.ts` names their directories by digest. */
const UNPACKED = ["cpa"];

/**
 * CLIProxyAPI is 78 MB of Go and comes to 20.3 MB at 19 (22.8 at 9, 20.0 at 22). It takes 40
 * seconds, so a file is compressed once and kept by its hash; unpacking it takes a fifth of one.
 */
const ZSTD_LEVEL = 19;

/** One embedded file: its name in the table, and the file to read at build time. */
export interface EmbeddedFile {
  name: string;
  path: string;
  /** What a compressed file (`.zst`) unpacks to. */
  unpacked?: { size: number; sha256: string };
}

const isDotfile = (segment: string): boolean => segment.startsWith(".");

const byName = (a: EmbeddedFile, b: EmbeddedFile): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** Every file in `dir`, named `<prefix>/<path inside it>`, dotfiles left out. */
export function filesIn(dir: string, prefix: string): EmbeddedFile[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !relative(dir, path).split(sep).some(isDotfile))
    .map((path) => ({
      name: `${prefix}/${relative(dir, path).split(sep).join("/")}`,
      path,
    }));
}

/** The hash of a directory's files, names and bytes: the name of its unpacked directory. */
export function digestOf(files: readonly EmbeddedFile[]): string {
  const hash = createHash("sha256");
  for (const { name, path } of [...files].sort(byName)) {
    hash.update(`${name}\0`);
    hash.update(readFileSync(path));
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * The workers a compiled host carries: each name's module in the table, and the module of a
 * dependency it runs. A worker module listens for its messages when it is loaded, so importing it
 * is all an entry of its own has to do.
 */
const WORKERS: Readonly<
  Record<string, { file: string; resolve: () => string }>
> = {
  extract: {
    file: "extract-worker.ts",
    // Beside the package's entry: its exports name the entry only.
    resolve: () =>
      join(
        dirname(
          Bun.resolveSync("@searxng-js/sex-page", resolve(import.meta.dirname)),
        ),
        "extract-worker.js",
      ),
  },
};

/**
 * A file compressed for the executable, named `<prefix>/<its name>.zst`, with what it has to unpack
 * to. `cache` keeps the compressed file from one build to the next, by the hash of the original.
 */
export async function compressed(
  path: string,
  prefix: string,
  cache: string,
): Promise<EmbeddedFile> {
  const bytes = readFileSync(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const packed = join(cache, `${sha256}-${ZSTD_LEVEL}.zst`);
  if (!existsSync(packed)) {
    mkdirSync(cache, { recursive: true });
    const part = `${packed}.${process.pid}.part`;
    writeFileSync(part, await Bun.zstdCompress(bytes, { level: ZSTD_LEVEL }));
    renameSync(part, packed);
  }
  return {
    name: `${prefix}/${path.split(sep).at(-1) ?? path}.zst`,
    path: packed,
    unpacked: { size: bytes.length, sha256 },
  };
}

/**
 * The page's files without their `.gz` copies. The build writes each compressible file three
 * times, as it is, `.gz` and `.br`; the host serves the `.br` to whoever takes it and makes the
 * gzip itself for whoever only takes that (`apps/eta/src/http.ts`).
 */
function pageFiles(dir: string): EmbeddedFile[] {
  const files = filesIn(dir, "web");
  const names = new Set(files.map(({ name }) => name));
  return files.filter(
    ({ name }) => !(name.endsWith(".gz") && names.has(name.slice(0, -3))),
  );
}

/** The text of `embedded.ts`. */
export function embeddedModule(
  files: readonly EmbeddedFile[],
  digests: Readonly<Record<string, string>>,
  resources: string,
  workers: readonly string[] = [],
): string {
  const sorted = [...files].sort(byName);
  const lines = [
    "// Generated by apps/eta/scripts/embed.ts; only `bun build --compile` reads this.",
    `import { embedResources } from ${JSON.stringify(resources)};`,
    ...sorted.map(
      ({ path }, index) =>
        `import file${index} from ${JSON.stringify(path)} with { type: "file" };`,
    ),
    "",
    "embedResources({",
    "  files: {",
    ...sorted.map(
      ({ name }, index) => `    ${JSON.stringify(name)}: file${index},`,
    ),
    "  },",
    `  digests: ${JSON.stringify(digests)},`,
    "  workers: {",
    // Relative to the host's module, which is where this one is too once bundled.
    ...workers.map(
      (name) =>
        `    ${JSON.stringify(name)}: new URL(${JSON.stringify(`./${WORKERS[name]?.file ?? name}`)}, import.meta.url).href,`,
    ),
    "  },",
    `  unpacked: ${JSON.stringify(
      Object.fromEntries(
        sorted.flatMap(({ name, unpacked }) =>
          unpacked === undefined ? [] : [[name, unpacked]],
        ),
      ),
    )},`,
    "});",
    "",
  ];
  return lines.join("\n");
}

/** Write the modules to `out`; returns the entries to compile, the host's first. */
export async function writeEmbedded(options: {
  out: string;
  /** The directory of the built frontend. */
  web: string;
  /**
   * The manifest of the daemon builds made with this host. The builds are not embedded: a machine
   * downloads its own (`apps/eta/src/machines/builds.ts`).
   */
  daemonManifest: string;
  /** CLIProxyAPI for this platform, and `cpa-launcher` where there is one; embedded compressed. */
  cpa: readonly string[];
  /** Where compressed files are kept between builds; beside `out` by default. */
  cache?: string;
}): Promise<string[]> {
  const { out } = options;
  const eta = resolve(import.meta.dirname, "..");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const cpa = await Promise.all(
    options.cpa.map((path) =>
      compressed(path, "cpa", options.cache ?? join(out, "..", "zst")),
    ),
  );
  const files = [
    ...filesIn(join(eta, "src", "migrations"), "migrations"),
    ...pageFiles(options.web),
    ...cpa,
    { name: "daemon/manifest.json", path: options.daemonManifest },
  ];
  const digests = Object.fromEntries(
    UNPACKED.map((dir) => [
      dir,
      digestOf(files.filter(({ name }) => name.startsWith(`${dir}/`))),
    ]),
  );

  const workers = Object.entries(WORKERS).map(([name, worker]) => {
    const module = worker.resolve();
    const path = join(out, worker.file);
    writeFileSync(
      path,
      `// Generated by apps/eta/scripts/embed.ts: the ${name} worker, an entry of its own.\nimport ${JSON.stringify(module)};\n`,
    );
    return { name, path };
  });

  const embedded = join(out, "embedded.ts");
  writeFileSync(
    embedded,
    embeddedModule(
      files,
      digests,
      join(eta, "src", "resources.ts"),
      workers.map(({ name }) => name),
    ),
  );
  const entry = join(out, "main.ts");
  const shell = resolve(eta, "..", "daemon", "src", "windows-shell.ts");
  writeFileSync(
    entry,
    [
      "// Generated by apps/eta/scripts/embed.ts: the table first, then the host, unless this is",
      "// the process a Windows service runs, which loads none of it.",
      `import ${JSON.stringify(`./${relative(dirname(entry), embedded)}`)};`,
      'if (process.argv[2] === "service-run") {',
      `  const { runServiceShell } = await import(${JSON.stringify(shell)});`,
      "  runServiceShell(process.argv.slice(3));",
      "} else {",
      `  await import(${JSON.stringify(join(eta, "src", "main.ts"))});`,
      "}",
      "",
    ].join("\n"),
  );
  return [entry, ...workers.map(({ path }) => path)];
}
