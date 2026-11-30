/**
 * The script a new machine runs to install the daemon: `curl -fsSL <primary>/machines/install.sh?code=<code> | sh`.
 *
 * It does on the machine what `install.ts` does over SSH: tell the platform by `uname`, fetch the
 * build for it, check it, keep it as `~/.eta/bin/eta-daemon`, register with the code
 * (`setup --no-wait`) and install the user service. The primary's address in it is the one the
 * script was fetched from, so the machine dials back the way it came.
 *
 * Where the build comes from is the host's to say (`builds.ts`). A released host names the file of
 * its release, and the machine downloads that itself: the host does not pass it on. A host with
 * the builds on its own disk serves them, to whoever holds the install code (which the download
 * checks but does not use up). Either way the script carries the hash the file must have, and a
 * download that fails or is another file stops it, saying which machine asked which address.
 */
import type { DaemonBuilds } from "./builds";
import { INSTALL_DOWNLOAD_PATH } from "@eta/client-contracts";

/** The platforms a daemon is built for, as `uname` is read below. */
const PLATFORMS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];

/** Quoted for a POSIX shell. */
export const quote = (value: string): string =>
  `'${value.replace(/'/g, `'\\''`)}'`;

/** The command the user is told to run. */
export function installCommand(origin: string, code: string): string {
  return `curl -fsSL '${origin}/machines/install.sh?code=${code}' | sh`;
}

/**
 * Shell that downloads `$url` to `~/.eta/bin/eta-daemon`: it wants `$url`, `$sha256` (of the file
 * at the address) and `$packed` (`gzip`, or anything else for the executable as it is). Only what
 * a bare Linux or macOS has: `curl`, `gzip`, and one of `sha256sum`, `shasum` and `openssl`.
 */
export const FETCH_DAEMON = `bin="$HOME/.eta/bin"
mkdir -p "$bin"
part="$bin/eta-daemon.part"
got="$part"
if [ "$packed" = gzip ]; then got="$part.gz"; fi
machine=$(hostname 2>/dev/null || uname -n)
if ! command -v curl >/dev/null 2>&1; then
  echo "eta: $machine has no curl to download the daemon with" >&2
  exit 1
fi
echo "Downloading eta-daemon from $url ..."
if ! curl -fsSL --retry 2 "$url" -o "$got"; then
  rm -f "$got"
  echo "eta: $machine could not download $url" >&2
  echo "eta: this machine fetches the daemon itself. Check that it can reach that address, and that the file is there." >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  sum=$(sha256sum "$got" | cut -d ' ' -f 1)
elif command -v shasum >/dev/null 2>&1; then
  sum=$(shasum -a 256 "$got" | cut -d ' ' -f 1)
elif command -v openssl >/dev/null 2>&1; then
  sum=$(openssl dgst -sha256 -r "$got" | cut -d ' ' -f 1)
else
  rm -f "$got"
  echo "eta: $machine has no sha256sum, shasum or openssl to check the download with" >&2
  exit 1
fi
if [ "$sum" != "$sha256" ]; then
  rm -f "$got"
  echo "eta: what $machine downloaded from $url is not the daemon of this eta host (sha256 $sum, expected $sha256). Nothing was installed." >&2
  exit 1
fi
if [ "$packed" = gzip ]; then
  gzip -dc "$got" > "$part"
  rm -f "$got"
fi
chmod 755 "$part"
mv -f "$part" "$bin/eta-daemon"
`;

/** One arm of the script's `case`: where this platform's build is, or why there is none. */
function arm(
  platform: string,
  origin: string,
  builds: DaemonBuilds | undefined,
): string {
  const build = builds?.get(platform);
  if (build === undefined) {
    const why =
      builds?.missing(platform) ?? "this eta host has no daemon builds";
    return `  ${platform}) echo ${quote(`eta: ${why}`)} >&2; exit 1 ;;`;
  }
  const { asset } = build;
  return asset === undefined
    ? `  ${platform}) url=${quote(`${origin}${INSTALL_DOWNLOAD_PATH}/${platform}`)}"?code=$code"; sha256=${quote(build.sha256)}; packed=no ;;`
    : `  ${platform}) url=${quote(asset.url)}; sha256=${quote(asset.sha256)}; packed=gzip ;;`;
}

export function installScript(
  origin: string,
  code: string,
  builds: DaemonBuilds | undefined,
): string {
  return `#!/bin/sh
# Installs eta-daemon for the eta host at ${origin}.
set -eu
origin=${quote(origin)}
code=${quote(code)}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "eta: the daemon runs on Linux and macOS, not $(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "eta: the daemon is built for x64 and arm64, not $(uname -m)" >&2; exit 1 ;;
esac

case "$os-$arch" in
${PLATFORMS.map((platform) => arm(platform, origin, builds)).join("\n")}
esac
${FETCH_DAEMON}
"$bin/eta-daemon" setup "$origin" "$code" --no-wait
"$bin/eta-daemon" install-service
# User services outlive the login only with lingering; a refusal is not a failure.
if [ "$os" = linux ] && command -v loginctl >/dev/null 2>&1; then
  loginctl enable-linger "$(id -un)" 2>/dev/null || true
fi
echo "Done. If the eta host asks, compare the fingerprint above with the one it shows."
`;
}
