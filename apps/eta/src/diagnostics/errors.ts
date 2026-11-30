/**
 * An error as the log keeps it: its stack, and under it what caused it and what it is made of.
 * The outermost error is often only where something was noticed.
 */

/** How far down the causes are followed, and how many errors of an aggregate are written. */
const MAX_DEPTH = 5;
const MAX_ERRORS = 10;

const indent = (text: string): string => text.replaceAll("\n", "\n  ");

function write(error: unknown, depth: number, seen: Set<unknown>): string {
  if (!(error instanceof Error)) return String(error);
  if (seen.has(error) || depth > MAX_DEPTH)
    return `${error.name}: ${error.message}`;
  seen.add(error);
  const parts = [error.stack ?? `${error.name}: ${error.message}`];
  if (error.cause !== undefined)
    parts.push(`Caused by: ${write(error.cause, depth + 1, seen)}`);
  if (error instanceof AggregateError)
    for (const [at, inner] of error.errors.slice(0, MAX_ERRORS).entries())
      parts.push(indent(`Error ${at + 1}: ${write(inner, depth + 1, seen)}`));
  return parts.join("\n");
}

/** Undefined for what is not an error: its text is the message already. */
export const errorDetail = (error: unknown): string | undefined =>
  error instanceof Error ? write(error, 0, new Set()) : undefined;
