/**
 * The credentials the host holds, for taking them out of the log: model providers' keys and headers
 * (`config.json`) and the tokens and secrets sealed in the `credential` table.
 */
import type { EncryptedCredentialTable } from "../credentials/table";
import { readFileSync, statSync } from "node:fs";

/** Names whose values are secret, in what is stored as an object. */
const SECRET_NAME =
  /token|secret|password|key|verifier|authorization|cookie|credential/i;

/** What such a name says about a secret instead: `token_endpoint`, `client_secret_expires_at`. */
const ABOUT_SECRET =
  /_(?:endpoint|expires_at|expires_in|issued_at|method|supported|type|uri|uris|url)$/i;

/** Headers that are about the request. What else a user sets may be what lets it in. */
const PUBLIC_HEADER =
  /^(?:accept|anthropic-(?:beta|version)|content-type|http-referer|openai-(?:beta|organization|project)|user-agent|x-title)$/i;

/** The secret strings in a stored value: itself, or what its fields named like secrets hold. */
function secretsIn(value: unknown, named = true): string[] {
  if (typeof value === "string") return named ? [value] : [];
  if (Array.isArray(value))
    return value.flatMap((item) => secretsIn(item, named));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([name, item]) =>
    secretsIn(item, SECRET_NAME.test(name) && !ABOUT_SECRET.test(name)),
  );
}

interface ConfigFile {
  providers?: unknown;
}

function providerSecrets(config: ConfigFile): string[] {
  const providers = Object.values(config.providers ?? {}) as {
    apiKey?: unknown;
    headers?: unknown;
  }[];
  return providers.flatMap((provider) => [
    ...secretsIn(provider?.apiKey),
    ...Object.entries(provider?.headers ?? {}).flatMap(([name, value]) =>
      secretsIn(value, !PUBLIC_HEADER.test(name)),
    ),
  ]);
}

/** Reads them anew when asked; the config only when the file moved. */
export function hostSecrets(
  credentials: EncryptedCredentialTable,
  configPath: string,
): () => string[] {
  let stamp: number | undefined;
  let fromConfig: string[] = [];
  return () => {
    try {
      const { mtimeMs } = statSync(configPath);
      if (mtimeMs !== stamp) {
        fromConfig = providerSecrets(
          JSON.parse(readFileSync(configPath, "utf8")) as ConfigFile,
        );
        stamp = mtimeMs;
      }
    } catch {
      // No config yet, or one half written by an editor: what was read before still counts.
    }
    return [
      ...fromConfig,
      ...credentials.values().flatMap((value) => secretsIn(value)),
    ];
  };
}
