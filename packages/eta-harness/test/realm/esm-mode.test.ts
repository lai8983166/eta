import type { Effect } from "../../src/realm/index";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import hostOs, { tmpdir } from "node:os";

import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Agent,
  mountGlobals,
  mountModules,
  mountNodeGlobals,
  Realm,
} from "../../src/realm/index";

let root = "";

/** The agent's own layer: what `eta.define` in its env.js writes to. */
const selfEnv = (agent: Agent) => agent.layers.get("self")!;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "esm-mode-test-"));
});

afterEach(() => {
  root = "";
});

describe("realm", () => {
  it("runs a module with top-level await and returns its default", async () => {
    const realm = new Realm({ name: "test" });
    const result = await realm.evaluate(
      `const n = await Promise.resolve(2);\nexport default n * 3;`,
    );
    expect(result.value).toBe(6);
  });

  it("a bare specifier resolves to the built-in, not npm", async () => {
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
    });
    await writeFile(join(root, "note.txt"), "bare");

    // No node_modules anywhere near `root`: if the bare specifier reached the
    // package resolver it would install the same-named npm dummy and fail.
    const result = await realm.evaluate(
      `import { readFile } from "fs/promises";\n\nconst text = await readFile(${JSON.stringify(join(root, "note.txt"))});\nexport default text;`,
      { identifier: join(root, "probe.js") },
    );

    expect(result.value).toBe("bare");
    expect(result.effects[0]?.name).toBe("fs.readFile");
  });

  it("a curated module answers a default import the way Node's interop does", async () => {
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
    });

    const result = await realm.evaluate(
      `import fs from "fs";\nexport default typeof fs.readFileSync;`,
      { identifier: join(root, "probe.js") },
    );

    expect(result.value).toBe("function");
  });

  it("a passthrough module answers with the host's own object", async () => {
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
    });

    const result = await realm.evaluate(
      `import os from "os";\nexport default os.platform;`,
      { identifier: join(root, "probe.js") },
    );

    expect(result.value).toBe(hostOs.platform);
  });

  it("the node globals are the host's own objects", async () => {
    const realm = new Realm({
      name: "test",
      mounts: (r) => {
        mountNodeGlobals(r);
        return mountModules(r, { root });
      },
    });

    const result = await realm.evaluate(`export default [process, Buffer];`, {
      identifier: join(root, "probe.js"),
    });

    const [realmProcess, realmBuffer] = result.value as unknown[];
    expect(realmProcess).toBe(process);
    expect(realmBuffer).toBe(Buffer);
  });

  it("child_process is a built-in that is not mounted, bare or prefixed", async () => {
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
    });

    const bare = await realm
      .evaluate(`import { execFile } from "child_process";\nexport default 1;`)
      .catch((e: Error) => e);
    expect(bare).toBeInstanceOf(Error);
    expect((bare as Error).message).toContain("not mounted");

    const prefixed = await realm
      .evaluate(
        `import { execFile } from "node:child_process";\nexport default 1;`,
      )
      .catch((e: Error) => e);
    expect(prefixed).toBeInstanceOf(Error);
    expect((prefixed as Error).message).toContain("not mounted");
  });

  it.skipIf(process.platform === "win32")(
    "effects carry the line and column that made the call",
    async () => {
      const realm = new Realm({
        name: "test",
        mounts: (r) => mountModules(r, { root }),
      });
      await writeFile(join(root, "note.txt"), "hello");

      const result = await realm.evaluate(
        `import { readFile } from "node:fs/promises";\n\nconst text = await readFile(${JSON.stringify(join(root, "note.txt"))});\nexport default text;`,
        { identifier: join(root, "probe.js") },
      );

      expect(result.value).toBe("hello");
      expect(result.effects).toHaveLength(1);
      expect(result.effects[0]?.name).toBe("fs.readFile");
      expect(result.effects[0]?.at.line).toBe(3);
      // 1-based, at the callee: `const text = await |readFile(`.
      expect(result.effects[0]?.at.column).toBe(
        "const text = await readFile(".indexOf("readFile") + 1,
      );
      expect(result.effects[0]?.status).toBe("ok");
    },
  );

  it("a failed binding is recorded and still throws into the script", async () => {
    const effects: Effect[] = [];
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
      onEffect: (effect) => effects.push(effect),
    });
    const error = await realm
      .evaluate(
        `import { readFile } from "node:fs/promises";\nexport default await readFile("/nope/missing");`,
        {
          identifier: join(root, "probe.js"),
        },
      )
      .catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("ENOENT");
    expect(effects.at(-1)?.status).toBe("failed");
  });

  it("a synchronous spin is cut off by the timeout", async () => {
    const realm = new Realm({ name: "test" });
    const error = await realm
      .evaluate(`while (true) {}`, { timeoutMs: 100 })
      .catch((e: Error) => e);
    expect((error as Error).message).toMatch(/timed out/i);
  });

  it("two realms do not share globals", async () => {
    const a = new Realm({ name: "a" });
    const b = new Realm({ name: "b" });
    await a.evaluate(`globalThis.leak = 7;`);
    expect(
      await b.evaluate(`export default typeof globalThis.leak;`),
    ).toMatchObject({ value: "undefined" });
  });
});

describe("modules", () => {
  it("imports a file URL whose path contains spaces", async () => {
    const dir = join(root, "module files");
    await mkdir(dir, { recursive: true });
    const modulePath = join(dir, "answer.js");
    await writeFile(modulePath, "export default 42;");
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
    });
    const result = await realm.evaluate(
      `import answer from ${JSON.stringify(pathToFileURL(modulePath).href)}; export default answer;`,
      { identifier: join(root, "probe.js") },
    );
    expect(result.value).toBe(42);
  });

  it("a relative import shares the realm and its globals", async () => {
    await mkdir(join(root, "lib"), { recursive: true });
    await writeFile(
      join(root, "lib", "count.js"),
      `export function count(text, needle) {\n  return text.split("\\n").filter((line) => line.includes(needle)).length;\n}\n`,
    );

    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
    });
    const result = await realm.evaluate(
      `import { count } from "./lib/count.js";\nexport default count("a\\nERROR b\\nc", "ERROR");`,
      { identifier: join(root, "probe.js") },
    );
    expect(result.value).toBe(1);
  });

  // Autoinstall is Bun's: it lives in `Bun.resolveSync`. Under plain node with
  // `--experimental-vm-modules` resolution walks node_modules by hand.
  it.skipIf(typeof (globalThis as { Bun?: unknown }).Bun === "undefined")(
    "a bare specifier resolves to a package",
    async () => {
      const realm = new Realm({
        name: "test",
        mounts: (r) => mountModules(r, { root }),
      });
      const result = await realm.evaluate(
        `import Queue from "yocto-queue";\nconst q = new Queue();\nq.enqueue(1);\nexport default q.size;`,
        { identifier: join(root, "probe.js") },
      );
      expect(result.value).toBe(1);
      // The install is a change in the project, not a hit in a global cache.
      expect(
        existsSync(join(root, "node_modules", "yocto-queue", "package.json")),
      ).toBe(true);
      const manifest = JSON.parse(
        await readFile(join(root, "package.json"), "utf8"),
      ) as {
        dependencies?: Record<string, string>;
      };
      expect(manifest.dependencies?.["yocto-queue"]).toBeDefined();
    },
  );

  it("an unmounted specifier names itself in the error", async () => {
    const effects: Effect[] = [];
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
      onEffect: (effect) => effects.push(effect),
      authorize: (request) =>
        request.name === "packages.install" ? "no installs here" : undefined,
    });
    const error = await realm
      .evaluate(`import thing from "left-pad";\nexport default thing;`, {
        identifier: join(root, "probe.js"),
      })
      .catch((e: Error) => e);
    expect((error as Error).message).toContain("left-pad");
    expect(effects.map((effect) => effect.status)).toEqual(["blocked"]);
  });
});

describe("env.js", () => {
  it("an ability is written as source and comes back on wake", async () => {
    const agent = new Agent({ root });
    selfEnv(agent).add("shout", `(text) => text.toUpperCase()`, {
      desc: "uppercase",
    });

    const result = await agent.run(
      `import eta from "eta"; const { shout } = eta.modules; export default shout("hi");`,
      {
        identifier: join(root, "probe.js"),
      },
    );
    expect(result.value).toBe("HI");
  });

  it("the hand-written half survives a write", async () => {
    const agent = new Agent({ root });
    selfEnv(agent).add("one", `() => 1`);
    const first = await readFile(join(root, "env.js"), "utf8");
    const withHand = `${first}\nexport const lastError = "boom";\n`;
    await writeFile(join(root, "env.js"), withHand);

    const again = new Agent({ root });
    selfEnv(again).add("two", `() => 2`);
    expect(await readFile(join(root, "env.js"), "utf8")).toContain(
      `export const lastError = "boom";`,
    );
  });
});

describe("authorize", () => {
  it("a refused call is recorded as blocked and never reaches the host", async () => {
    const target = join(root, "keep.txt");
    await writeFile(target, "still here");

    const effects: Effect[] = [];
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
      onEffect: (effect) => effects.push(effect),
      authorize: (request) =>
        request.name === "fs.rm" ? "no deleting files" : undefined,
    });

    const error = await realm
      .evaluate(
        `import { rm } from "node:fs/promises";\nexport default await rm(${JSON.stringify(target)});`,
        { identifier: join(root, "probe.js") },
      )
      .catch((e: Error) => e);

    expect((error as Error).message).toContain("no deleting files");
    expect(effects.at(-1)).toMatchObject({
      name: "fs.rm",
      status: "blocked",
      detail: "no deleting files",
    });
    expect(await readFile(target, "utf8")).toBe("still here");
  });

  it("the authorizer may take its time", async () => {
    const asked: string[] = [];
    const realm = new Realm({
      name: "test",
      mounts: (r) => mountModules(r, { root }),
      authorize: async (request) => {
        await new Promise((done) => setTimeout(done, 5));
        asked.push(request.name);
        return undefined;
      },
    });

    const result = await realm.evaluate(
      `import { readdir } from "node:fs/promises";\nexport default (await readdir(${JSON.stringify(root)})).length;`,
      { identifier: join(root, "probe.js") },
    );
    expect(result.value).toBeGreaterThanOrEqual(0);
    expect(asked).toEqual(["fs.readdir"]);
  });
});

describe("kill", () => {
  it("a killed realm stops answering", async () => {
    const realm = new Realm({ name: "test" });
    expect((await realm.evaluate(`export default 1;`)).value).toBe(1);
    realm.kill();
    await expect(realm.evaluate(`export default 2;`)).rejects.toThrow(/killed/);
  });

  it("an agent comes back after its realm was killed", async () => {
    const agent = new Agent({ root });
    selfEnv(agent).add("one", `() => 1`);
    expect(
      (
        await agent.run(
          `import eta from "eta"; const { one } = eta.modules; export default one();`,
          {
            identifier: join(root, "p.js"),
          },
        )
      ).value,
    ).toBe(1);

    agent.dispose();
    const after = await agent.run(
      `import eta from "eta"; const { one } = eta.modules; export default one() + 1;`,
      {
        identifier: join(root, "p2.js"),
      },
    );
    expect(after.value).toBe(2);
  });
});

describe("waking", () => {
  it("two runs arriving at once wake the realm once", async () => {
    await writeFile(
      join(root, "env.js"),
      `import eta from "eta"; const marked = await eta.platform.mark(); eta.define("seen", () => marked);\n`,
    );
    let marks = 0;
    const agent = new Agent({
      root,
      hooks: {
        platform: {
          mark: async () => {
            marks += 1;
            return marks;
          },
        },
      },
    });

    const [a, b] = await Promise.all([
      agent.run(
        `import eta from "eta"; const { seen } = eta.modules; export default seen();`,
        {
          identifier: join(root, "a.js"),
        },
      ),
      agent.run(
        `import eta from "eta"; const { seen } = eta.modules; export default seen();`,
        {
          identifier: join(root, "b.js"),
        },
      ),
    ]);

    expect(marks).toBe(1);
    expect(a.value).toBe(1);
    expect(b.value).toBe(1);
  });

  it("a failed wake is not remembered as a success", async () => {
    await writeFile(join(root, "env.js"), `throw new Error("boom");\n`);
    const agent = new Agent({ root });

    await expect(agent.run(`export default 1;`)).rejects.toThrow(/boom/);

    // The failed attempt is not remembered as a wake: the next run tries again.
    await expect(agent.run(`export default 2;`)).rejects.toThrow(/boom/);

    await writeFile(join(root, "env.js"), `export const fixed = 2;\n`);
    expect((await agent.run(`export default 3;`)).value).toBe(3);
  });
});

describe("$", () => {
  it.skipIf(process.platform === "win32")(
    "the shell is there without importing anything",
    async () => {
      const agent = new Agent({ root });
      const script =
        "const out = await $`echo hi`;\nexport default { stdout: out.stdout.trim(), code: out.exitCode };";
      const result = await agent.run(script, {
        identifier: join(root, "probe.js"),
      });
      expect(result.value).toEqual({ stdout: "hi", code: 0 });
    },
  );

  it.skipIf(process.platform === "win32")(
    "a failing command throws the way zx throws",
    async () => {
      const agent = new Agent({ root });
      const script = "await $`exit 3`;\nexport default 0;";
      const error = (await agent
        .run(script, { identifier: join(root, "probe.js") })
        .catch((e: Error) => e)) as Error;
      // Bun and Node word the same failure differently; both name the code.
      expect(error.message).toMatch(/zx error|exit code:? 3/);
    },
  );

  it("the chained methods a prompt promises work inside the realm", async () => {
    const agent = new Agent({ root });
    const script = [
      "const started = Date.now();",
      "let timedOut = false;",
      "try { await $`sleep 5`.timeout('300ms'); } catch { timedOut = true; }",
      "const elapsed = Date.now() - started;",
      "const failed = await $`exit 3`.nothrow();",
      "const quiet = await $`echo hi`.quiet();",
      "const piped = await $`echo a b c`.pipe($`wc -w`);",
      "export default { timedOut, fast: elapsed < 3000, code: failed.exitCode, quiet: quiet.stdout.trim(), words: piped.stdout.trim() };",
    ].join("\n");
    const result = await agent.run(script, {
      identifier: join(root, "probe.js"),
    });
    expect(result.value).toEqual({
      timedOut: true,
      fast: true,
      code: 3,
      quiet: "hi",
      words: "3",
    });
  });

  it.skipIf(process.platform === "win32")(
    "commands record $ effects with callsite and status",
    async () => {
      const agent = new Agent({ root });
      const result = await agent.run(
        [
          "await $`true`;",
          "await $`exit 3`.nothrow();",
          "await $({ nothrow: true })`exit 2`;",
          "$.sync`echo sync`;",
          "export default 1;",
        ].join("\n"),
        {
          identifier: join(root, "probe.js"),
        },
      );
      expect(result.effects).toHaveLength(4);
      expect(result.effects[0]).toMatchObject({
        name: "$",
        status: "ok",
        detail: "true",
        at: { line: 1 },
      });
      expect(result.effects[1]).toMatchObject({
        name: "$",
        status: "failed",
        detail: "exit 3",
        at: { line: 2 },
      });
      expect(result.effects[2]).toMatchObject({
        name: "$",
        status: "failed",
        detail: "exit 2",
        at: { line: 3 },
      });
      expect(result.effects[3]).toMatchObject({
        name: "$",
        status: "ok",
        detail: "echo sync",
        at: { line: 4 },
      });
      agent.dispose();
    },
  );

  it.skipIf(process.platform === "win32")(
    ".timeout() kills background grandchildren holding stdout and settles promptly",
    async () => {
      const agent = new Agent({ root, cwd: root });
      const started = Date.now();
      const res = await agent.run(
        [
          "const out = await $`sh -c 'sleep 30 & echo $! > bg1.pid; echo ok'`.timeout('300ms');",
          "let waitTimedOut = false;",
          "try { await $`sh -c 'sleep 30 & echo $! > bg2.pid; wait'`.timeout('300ms'); } catch { waitTimedOut = true; }",
          "export default { stdout: out.stdout.trim(), waitTimedOut };",
        ].join("\n"),
        { identifier: join(root, "timeout.js") },
      );
      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(2000);
      expect(res.value).toEqual({ stdout: "ok", waitTimedOut: true });
      await new Promise((resolve) => setTimeout(resolve, 100));
      for (const file of ["bg1.pid", "bg2.pid"]) {
        const pid = Number((await readFile(join(root, file), "utf8")).trim());
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch (error) {
          alive = (error as NodeJS.ErrnoException).code !== "ESRCH";
        }
        expect(alive).toBe(false);
      }
      agent.dispose();
    },
  );

  it.skipIf(process.platform === "win32")(
    "respects an explicit caller signal option without overriding it",
    async () => {
      const neverAborted = new AbortController();
      const customAc = new AbortController();
      const agent = new Agent({
        root,
        cwd: root,
        hooks: {
          state: { customSignal: customAc.signal },
          signal: () => neverAborted.signal,
        },
      });
      setTimeout(() => customAc.abort(new Error("caller abort")), 40);
      const started = Date.now();
      const error = await agent
        .run(
          [
            'import eta from "eta";',
            "await $({ signal: eta.state.customSignal })`sleep 10`;",
          ].join("\n"),
          { identifier: join(root, "custom-signal.js") },
        )
        .catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(Date.now() - started).toBeLessThan(2000);
      agent.dispose();
    },
  );
});

describe("fetch abort", () => {
  it("fetch aborts when hooks.signal aborts", async () => {
    const sockets = new Set<import("node:net").Socket>();
    const server = createServer((_req, _res) => {
      // Intentionally leave request hanging until client aborts.
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    try {
      const address = server.address() as { port: number };
      const controller = new AbortController();
      const realm = new Realm({ name: "fetch-abort" });
      mountGlobals(realm, () => controller.signal);

      setTimeout(() => controller.abort(new Error("cancel fetch")), 40);
      const started = Date.now();
      const error = await realm
        .evaluate(
          `export default await fetch("http://127.0.0.1:${address.port}/hang");`,
        )
        .catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(Date.now() - started).toBeLessThan(2000);
      realm.kill();
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
