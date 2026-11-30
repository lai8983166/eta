/**
 * Taking credentials out of what the log keeps.
 *
 * Two ways: the values the host knows to be secret, and the shapes credentials come in. It is done
 * before an entry is stored, so the panel, a copied report and an export all hold the same text.
 * A value that is encoded some other way comes through, so it is a guard against accidents and
 * not a boundary.
 */

/** Shorter than this and a "secret" would be cut out of ordinary words. */
const MIN_SECRET = 8;

const HIDDEN = "[redacted]";

const SHAPES: readonly [RegExp, string][] = [
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  // user:password@ in an address
  [/(\b[a-z][a-z\d+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${HIDDEN}@`],
  // A value under a name that says what it is: in a query string, a header or JSON.
  [
    /\b((?:[a-z]+[_-])*(?:api[_-]?key|authorization|cookie|password|secret|token)["']?\s*[:=]\s*["']?)(?!\[redacted\]|(?:bearer|basic) )[^\s"',;&}]{4,}/gi,
    `$1${HIDDEN}`,
  ],
  [/([?&](?:code|key|sig|signature)=)[^\s&#"']+/gi, `$1${HIDDEN}`],
  [/\b(?:sk|pk|rk|ak|xox[abprs]|gh[opsu]|github_pat)[-_][\w-]{12,}/g, HIDDEN],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, HIDDEN],
  // Capability addresses: the path is the credential.
  [/(\/(?:preview|share)\/)[\w.~-]{12,}/g, `$1${HIDDEN}`],
];

export function scrub(text: string, secrets: readonly string[]): string {
  let clean = text;
  // Longest first: one secret can be part of another.
  for (const secret of secrets
    .filter((value) => value.length >= MIN_SECRET)
    .sort((a, b) => b.length - a.length))
    clean = clean.replaceAll(secret, HIDDEN);
  for (const [shape, put] of SHAPES) clean = clean.replace(shape, put);
  return clean;
}
