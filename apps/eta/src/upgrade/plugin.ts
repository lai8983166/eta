/**
 * The `upgrade` target, and `/upgrade/status`: what the page's update button stands on.
 *
 * The actions go over the socket like any other, and are the user's: nothing an agent has reaches
 * them. The status is plain HTTP on purpose. The socket is the first thing to go in a restart and
 * the last to come back, while a page that polls this address needs nothing but an answer or the
 * lack of one, and it is the one thing that can tell a host restarting from an upgrade that ended.
 */
import type {
  UpgradeBlock,
  UpgradeBusy,
  UpgradeCheckView,
  UpgradeResults,
  UpgradeTokenView,
  UpgradeUpstreamSource,
  UpgradeUpstreamView,
} from "@eta/client-contracts";
import type { SettingStore } from "../settings/store";
import type { HostService } from "./service";
import process from "node:process";
import {
  BUILT_UPSTREAM,
  chooseUpstream,
  parseUpstream,
  Releases,
  releaseToken,
  UPSTREAM_SETTING,
  upstreamLabel,
} from "@eta/releases";
import { COMPILED } from "../resources";
import { loadSecretKey } from "../secret";
import { VERSION } from "../version";
import { Args, productPlugin } from "../wire";
import { PRERELEASE_SETTING } from "./database";
import { findHostService, sameFile } from "./service";
import { readStatus } from "./status";
import {
  cleanToken,
  openToken,
  sealToken,
  TOKEN_SETTING,
  tokenHost,
} from "./token";
import { heldOnPrerelease, versionOrder } from "./upgrade";
import { cancelWorker, startWorker } from "./worker";

const STATUS_PATH = "/upgrade/status";
/** What the page's button gives agents to end before it gives up, as the command line does. */
const WAIT_MINUTES = 10;

export interface UpgradePluginOptions {
  dataDir: string;
  /** What a restart would stop. */
  busy: () => UpgradeBusy[];
  settings: Pick<SettingStore, "get" | "set" | "delete">;
  /** The rest is here for a test. */
  version?: string;
  compiled?: boolean;
  execPath?: string;
  platform?: NodeJS.Platform;
  releases?: Pick<Releases, "latest">;
  findToken?: typeof releaseToken;
  findService?: () => Promise<HostService | undefined>;
  start?: typeof startWorker;
  cancel?: typeof cancelWorker;
}

/**
 * What stands in the way when nothing runs this host. A desktop app runs its host as a service of
 * its own (`desktop.ts`); one that does not say so is an older app, or one running a checkout, and
 * a Windows service is not the way for it.
 */
const noService = (options: UpgradePluginOptions): UpgradeBlock =>
  (options.platform ?? process.platform) === "win32" &&
  process.env.ETA_DESKTOP_SUMMARY === undefined
    ? "no-windows-service"
    : "no-service";

/** Only a compiled host that its own running service runs can be restarted from the page. */
async function blockedBy(
  options: UpgradePluginOptions,
): Promise<{ blocked: UpgradeBlock | null; service?: HostService }> {
  if (!(options.compiled ?? COMPILED)) return { blocked: "source" };
  const service = await (options.findService ?? findHostService)();
  const status = await service?.status();
  if (service === undefined || status?.running !== true)
    return { blocked: noService(options) };
  return sameFile(service.program, options.execPath ?? process.execPath)
    ? { blocked: null, service }
    : { blocked: "other-file" };
}

/** What the settings say this host takes its releases from, if they say. */
function savedUpstream(
  settings: Pick<SettingStore, "get">,
): string | undefined {
  const stored = settings.get(UPSTREAM_SETTING);
  return typeof stored === "string" ? stored : undefined;
}

/**
 * Whose releases this host takes right now, as `parseUpstream` reads it: also where a machine
 * downloads this host's daemon from (`machines/builds.ts`).
 */
export const upstreamOf = (settings: Pick<SettingStore, "get">): string =>
  chooseUpstream({ saved: savedUpstream(settings) }).text;

/** Which upstream counts here, and what the page needs to say about it. */
function currentUpstream({ settings }: UpgradePluginOptions): {
  text: string;
  view: UpgradeUpstreamView;
} {
  const saved = savedUpstream(settings);
  const { source, text } = chooseUpstream({ saved });
  return {
    text,
    view: {
      label: upstreamLabel(text),
      // `chooseUpstream` only says `flag` when given one, and no page can.
      source: source as UpgradeUpstreamSource,
      saved: saved === undefined ? null : upstreamLabel(saved),
      fallback: upstreamLabel(BUILT_UPSTREAM),
    },
  };
}

/** How much of a release's notes goes to the page: the start is what it shows. */
const NOTES_CHARS = 4000;

/** The switch under Settings → Update: what the worker reads too (`savedPrerelease`). */
const prereleaseOn = ({ settings }: UpgradePluginOptions): boolean =>
  settings.get(PRERELEASE_SETTING) === true;

async function check(options: UpgradePluginOptions): Promise<UpgradeCheckView> {
  const version = options.version ?? VERSION;
  const prerelease = prereleaseOn(options);
  const { blocked } = await blockedBy(options).catch(() => ({
    blocked: noService(options),
  }));
  const { text, view: upstream } = currentUpstream(options);
  const stored = options.settings.get(TOKEN_SETTING);
  const token: UpgradeTokenView = {
    host: null,
    from: null,
    saved: tokenHost(stored) ?? null,
  };
  try {
    const parsed = parseUpstream(text);
    if (parsed.kind !== "other") token.host = parsed.host;
    const found = await (options.findToken ?? releaseToken)(
      parsed,
      process.env,
      stored === undefined
        ? undefined
        : openToken(loadSecretKey(options.dataDir), stored),
    );
    token.from = found.from ?? null;
    const releases =
      options.releases ??
      new Releases({ upstream: text, token: () => Promise.resolve(found) });
    const release = await releases.latest({ prerelease });
    const latest = release.version;
    const order = versionOrder(latest, version);
    const available = latest !== version && (order === undefined || order > 0);
    return {
      version,
      latest,
      available,
      prerelease,
      heldOnPrerelease:
        !available && heldOnPrerelease(version, latest, prerelease),
      blocked,
      busy: options.busy(),
      upstream,
      token,
      notes:
        available && release.notes !== undefined
          ? {
              text: release.notes.slice(0, NOTES_CHARS),
              url: release.page ?? null,
            }
          : null,
      error: null,
    };
  } catch (error) {
    return {
      version,
      latest: null,
      available: false,
      prerelease,
      heldOnPrerelease: false,
      blocked,
      busy: options.busy(),
      upstream,
      token,
      notes: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function upgradePlugin(
  options: UpgradePluginOptions,
  applied: () => void,
) {
  return productPlugin(
    "upgrade",
    ({ wire }) => {
      const offs = [
        wire.handle("upgrade", "check", async () => ({
          result: await check(options),
        })),
        wire.handle("upgrade", "start", async (call) => {
          const force = new Args(call).optionalBoolean("force") === true;
          const { blocked, service } = await blockedBy(options);
          if (service === undefined)
            throw new Error(`this host cannot upgrade itself: ${blocked}`);
          const id = await (options.start ?? startWorker)({
            dataDir: options.dataDir,
            program: service.program,
            from: options.version ?? VERSION,
            force,
            waitMinutes: WAIT_MINUTES,
          });
          const result: UpgradeResults["start"] = { id };
          return { result };
        }),
        wire.handle("upgrade", "setUpstream", async (call) => {
          const given = new Args(call).optionalString("upstream");
          if (given === undefined) options.settings.delete(UPSTREAM_SETTING);
          else options.settings.set(UPSTREAM_SETTING, parseUpstream(given).api);
          const result: UpgradeResults["setUpstream"] =
            currentUpstream(options).view;
          return { result };
        }),
        wire.handle("upgrade", "setToken", async (call) => {
          const given = new Args(call).optionalString("token");
          const { settings, dataDir } = options;
          if (given === undefined) settings.delete(TOKEN_SETTING);
          else {
            const { host, kind } = parseUpstream(currentUpstream(options).text);
            if (kind === "other")
              throw new Error(
                "this upstream is not GitHub: it takes ETA_RELEASES_TOKEN",
              );
            const token = cleanToken(given);
            const key = loadSecretKey(dataDir);
            settings.set(TOKEN_SETTING, sealToken(key, { host, token }));
          }
          const result: UpgradeResults["setToken"] = {
            saved: tokenHost(settings.get(TOKEN_SETTING)) ?? null,
          };
          return { result };
        }),
        wire.handle("upgrade", "setPrerelease", async (call) => {
          const on = new Args(call).optionalBoolean("prerelease") === true;
          if (on) options.settings.set(PRERELEASE_SETTING, true);
          else options.settings.delete(PRERELEASE_SETTING);
          const result: UpgradeResults["setPrerelease"] = {
            prerelease: prereleaseOn(options),
          };
          return { result };
        }),
        wire.handle("upgrade", "cancel", async () => {
          const cancelled = await (options.cancel ?? cancelWorker)(
            options.dataDir,
          );
          const result: UpgradeResults["cancel"] = { cancelled };
          return { result };
        }),
      ];
      return () => {
        for (const off of offs.splice(0)) off();
      };
    },
    applied,
  );
}

/** Behind the same token as the page, like everything but `/up`. */
export function upgradeRoutes(
  request: Request,
  dataDir: string,
): Response | undefined {
  if (new URL(request.url).pathname !== STATUS_PATH) return undefined;
  return Response.json(readStatus(dataDir) ?? null, {
    headers: { "cache-control": "no-store" },
  });
}
