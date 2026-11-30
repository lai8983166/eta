/**
 * Everything on the port that is not the socket: the built web, `/up` and `/version`.
 *
 * The web is one `index.html` and hashed files under `assets/`, in a directory or inside a
 * compiled host, and the routes live in the browser, so a path that is no file falls back to
 * `index.html` (`/workspace/tasks` is a page, not a missing file). The one path that never reaches
 * this file is `/ws`: the transport upgrades it before asking the host for anything.
 *
 * The web build writes each file worth compressing a second time as `<file>.br` (and a third as
 * `<file>.gz`, which a compiled host leaves out). A request that takes brotli gets that copy. One
 * that only takes gzip (a browser on plain `http://` offers nothing else) gets the `.gz` copy when
 * there is one and otherwise the file gzipped here, once, and kept. Anything else gets the file as
 * it is.
 */
import type { BunFile } from "bun";
import { stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { embeddedFiles } from "./resources";

const gzipped = promisify(gzip);

/** The immutable names the web build writes under `assets/` are the only ones safe to cache for good. */
const IMMUTABLE = "public, max-age=31536000, immutable";

/** The page's files, each at a path under `root`. */
interface WebFiles {
  root: string;
  file: (path: string) => Promise<BunFile | undefined>;
}

function directory(root: string): WebFiles {
  return {
    root,
    file: async (path) => {
      try {
        return (await stat(path)).isFile() ? Bun.file(path) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * The page inside a compiled host. Its root is a path nothing reads, there for the same checks as
 * a directory's. A file inside an executable has lost its name, so it gets the type of its own.
 */
function embedded(files: Readonly<Record<string, string>>): WebFiles {
  const root = resolve("/web");
  return {
    root,
    file: async (path) => {
      const inside = files[relative(root, path).split(sep).join("/")];
      return inside === undefined
        ? undefined
        : Bun.file(inside, { type: Bun.file(path).type });
    },
  };
}

/** The codings a request takes, from its `Accept-Encoding`: a name with `q=0` is one it refuses. */
function accepted(request: Request): Set<string> {
  const codings = new Set<string>();
  for (const part of (request.headers.get("accept-encoding") ?? "").split(
    ",",
  )) {
    const [name = "", ...params] = part.split(";").map((text) => text.trim());
    const q = params.find((param) => param.startsWith("q="))?.slice(2);
    if (name !== "" && (q === undefined || Number(q) > 0))
      codings.add(name.toLowerCase());
  }
  return codings;
}

/**
 * Files gzipped for requests that take nothing better, by path and by what the file was when it
 * was read: a page rebuilt under a running host is compressed again.
 */
const gzips = new Map<string, { stamp: string; bytes: Promise<Uint8Array> }>();

function gzipOf(path: string, file: BunFile): Promise<Uint8Array> {
  const stamp = `${file.size}:${file.lastModified}`;
  let kept = gzips.get(path);
  if (kept?.stamp !== stamp) {
    const bytes = file.bytes().then(async (plain) => await gzipped(plain));
    kept = { stamp, bytes };
    gzips.set(path, kept);
    // Not kept when it failed: the next request tries again.
    bytes.catch(() => gzips.delete(path));
  }
  return kept.bytes;
}

/**
 * The response for a file of the page, in the smallest coding the request takes. Only a file the
 * build compressed (it has a `.br` beside it) is ever sent compressed: the rest are fonts and
 * pictures, which would not shrink.
 */
async function send(
  web: WebFiles,
  path: string,
  file: BunFile,
  request: Request,
  cacheControl: string,
): Promise<Response> {
  const brotli = await web.file(`${path}.br`);
  if (brotli === undefined)
    return new Response(file, { headers: { "cache-control": cacheControl } });
  const takes = accepted(request);
  const headers = {
    "cache-control": cacheControl,
    "content-type": file.type,
    vary: "Accept-Encoding",
  };
  if (takes.has("br"))
    return new Response(brotli, {
      headers: { ...headers, "content-encoding": "br" },
    });
  if (takes.has("gzip")) {
    const body = (await web.file(`${path}.gz`)) ?? (await gzipOf(path, file));
    return new Response(body, {
      headers: { ...headers, "content-encoding": "gzip" },
    });
  }
  return new Response(file, { headers });
}

/**
 * The host's HTTP side: the page in `webDir`, or the one a compiled host carries. With neither the
 * host serves no page: `/up` still answers (a supervisor asks it) and everything else is the
 * transport's 404.
 */
export function createWebRoutes(
  webDir: string | undefined,
): (request: Request) => Promise<Response | undefined> {
  const carried = embeddedFiles("web");
  const web =
    webDir !== undefined
      ? directory(resolve(webDir))
      : carried === undefined
        ? undefined
        : embedded(carried);

  return async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/up") return new Response("ok");
    if (web === undefined) return undefined;
    const { root } = web;

    if (pathname === "/version") {
      // The id of the bundle on disk, read per request: a rebuild under a running host is
      // what a tab's "an update is waiting" check has to see.
      const id = await (await web.file(join(root, "BUILD")))
        ?.text()
        .catch(() => undefined);
      if (id === undefined || id.trim() === "") return undefined;
      return new Response(id.trim(), {
        headers: { "cache-control": "no-store" },
      });
    }

    if (request.method !== "GET" && request.method !== "HEAD") return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return new Response("bad request", { status: 400 });
    }
    // The URL parser has already folded `..` away; a decoded `%2e%2e` or a backslash is the
    // rest of the way out of the directory, so the resolved path has to stay inside it.
    const path = resolve(root, `.${decoded.replaceAll("\\", "/")}`);
    if (path !== root && !path.startsWith(root + sep)) return undefined;

    const file = await web.file(path);
    if (file !== undefined) {
      const assets = path.startsWith(join(root, "assets") + sep);
      return await send(
        web,
        path,
        file,
        request,
        assets ? IMMUTABLE : "no-cache",
      );
    }
    // A missing file under assets/ is a missing file: answering it with the page would hand
    // the browser HTML where it asked for a script.
    if (decoded.startsWith("/assets/")) return undefined;
    const index = await web.file(join(root, "index.html"));
    if (index === undefined) return undefined;
    return await send(
      web,
      join(root, "index.html"),
      index,
      request,
      "no-cache",
    );
  };
}
