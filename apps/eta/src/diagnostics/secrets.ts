/**
 * The credentials the host holds, for taking them out of the log: model providers' keys and headers
 * (`config.json`) and everything sealed in the `credential` table (sign-ins, integrations).
 */
import type { EncryptedCredentialTable } from "../credentials/table";
import { readFileSync, statSync } from "node:fs";

/** Names whose values are secret, in what is stored as an object. */
const SECRET_NAME = /token|secret|password|key|verifier|authorization|cookie/i;

/** The secret strings in a stored value: itself, or what its fields named like secrets hold. */
function secretsIn(value: unknown, named = true): string[] {
  if (typeof value === "string") return named ? [value] : [];
  if (Array.isArray(value))
    return value.flatMap((item) => secretsIn(item, named));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([name, item]) =>
    secretsIn(item, SECRET_NAME.test(name)),
  );
}

interface ConfigFile {
  providers?: unknown;
}

/** A provider's headers are whatever the user wrote, so all of them count. */
function providerSecrets(config: ConfigFile): string[] {
  const providers = Object.values(config.providers ?? {}) as {
    apiKey?: unknown;
    headers?: unknown;
  }[];
  return providers.flatMap((provider) => [
    ...secretsIn(provider?.apiKey),
    ...Object.values(provider?.headers ?? {}).flatMap((value) =>
      secretsIn(value),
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
