import { cleanup, effect, signal, untracked } from "nsh";
import { settled } from "../../../components/pending";
import { useHost } from "../../../services/host";
import { logProblem } from "../../../services/problem-text";

// What the pages of "Logs & debugging" read with calls, kept current: the host's state only says
// that something newer is there.

/** How long changes gather before the host is asked again. */
const REFRESH_MS = 300;
/** How many pages a refresh reads to meet what is already listed before it starts over. */
const CATCH_UP_PAGES = 5;

/** Runs `work` shortly after the connection opens again or `moved` changes; `key` at once. */
function whenMoved(options: {
  key: () => string;
  moved: () => unknown;
  start: () => void;
  refresh: () => void;
}) {
  const host = useHost();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let key: string | undefined;
  let moved: unknown;
  let open = false;
  effect(() => {
    const now = {
      key: options.key(),
      moved: options.moved(),
      open: host.state().status === "open",
    };
    const started = now.key !== key;
    const newer = now.moved !== moved || (now.open && !open);
    ({ key, moved, open } = now);
    untracked(() => {
      if (started) {
        clearTimeout(timer);
        timer = undefined;
        options.start();
      } else if (newer && now.open) {
        // Not put off by the next change: a host that keeps logging is still read.
        timer ??= setTimeout(() => {
          timer = undefined;
          options.refresh();
        }, REFRESH_MS);
      }
    });
  });
  cleanup(() => clearTimeout(timer));
}

/** One answer, read again when there is something new. The latest answer stays while it is. */
export function createReading<T>(options: {
  /** What is read: another key starts over. */
  key?: () => string;
  moved: () => unknown;
  read: () => Promise<T>;
}) {
  const value = signal<T | undefined>(undefined);
  const problem = signal<unknown>(undefined);
  const retrying = signal(false);
  let asked = 0;
  let applied = 0;
  let floor = 0;
  async function load() {
    const turn = ++asked;
    try {
      const answer = await options.read();
      if (turn < applied || turn <= floor) return;
      applied = turn;
      value.set(answer);
      problem.set(undefined);
    } catch (error) {
      if (turn < applied || turn <= floor) return;
      logProblem(error);
      problem.set(error);
    } finally {
      if (turn === asked) retrying.set(false);
    }
  }
  function reset() {
    floor = asked;
    value.set(undefined);
    problem.set(undefined);
    void load();
  }
  whenMoved({
    key: options.key ?? (() => ""),
    moved: options.moved,
    start: reset,
    refresh: () => void load(),
  });
  const here = settled(() => value() !== undefined || problem() !== undefined);
  return {
    value,
    problem,
    retrying,
    status: () =>
      !here()
        ? ("loading" as const)
        : value() === undefined
          ? ("error" as const)
          : ("empty" as const),
    reset,
    retry() {
      retrying.set(true);
      void load();
    },
  };
}

export type Reading<T> = ReturnType<typeof createReading<T>>;

/** A list read a page at a time, newest first, that grows at both ends. */
export function createFeed<T extends { id: number }>(options: {
  key: () => string;
  moved: () => unknown;
  read: (before?: number) => Promise<{ items: T[]; more: boolean }>;
}) {
  const items = signal<T[] | undefined>(undefined);
  const more = signal(false);
  const problem = signal<unknown>(undefined);
  const retrying = signal(false);
  const loadingMore = signal(false);
  /** The query asked for now: what an earlier one answers is dropped. */
  let query = 0;
  /** Whether what is listed is still an earlier query's, shown until this one is answered. */
  let outdated = false;
  let asked = 0;
  let applied = 0;

  function merge(fresh: T[], freshMore: boolean, held: T[]) {
    const oldest = fresh.at(-1)?.id;
    // Without more there is nothing older than the page itself: the rest was cleared or aged out.
    const older =
      freshMore && oldest !== undefined
        ? held.filter((item) => item.id < oldest)
        : [];
    items.set([...fresh, ...older]);
    if (older.length === 0) more.set(freshMore);
  }

  async function load() {
    const current = query;
    const turn = ++asked;
    const stale = () => current !== query || turn < applied;
    try {
      let { items: fresh, more: freshMore } = await options.read();
      const held = () => (outdated ? [] : (untracked(items) ?? []));
      const newest = held()[0]?.id;
      const meets = () =>
        newest === undefined || fresh.some((item) => item.id <= newest);
      for (
        let page = 1;
        page < CATCH_UP_PAGES && freshMore && !meets() && !stale();
        page++
      ) {
        const next = await options.read(fresh.at(-1)?.id);
        fresh = [...fresh, ...next.items];
        freshMore = next.more;
      }
      if (stale()) return;
      applied = turn;
      merge(fresh, freshMore, meets() ? held() : []);
      outdated = false;
      problem.set(undefined);
    } catch (error) {
      if (stale()) return;
      logProblem(error);
      if (outdated) items.set(undefined);
      problem.set(error);
    } finally {
      if (turn === asked) retrying.set(false);
    }
  }

  function reset() {
    query++;
    outdated = true;
    more.set(false);
    problem.set(undefined);
    loadingMore.set(false);
    void load();
  }

  async function loadMore() {
    const before = items()?.at(-1)?.id;
    if (before === undefined || outdated || loadingMore()) return;
    const current = query;
    loadingMore.set(true);
    try {
      const page = await options.read(before);
      if (current !== query || untracked(items)?.at(-1)?.id !== before) return;
      items.update((all) => [...(all ?? []), ...page.items]);
      more.set(page.more);
      problem.set(undefined);
    } catch (error) {
      if (current !== query) return;
      logProblem(error);
      problem.set(error);
    } finally {
      if (current === query) loadingMore.set(false);
    }
  }

  whenMoved({
    key: options.key,
    moved: options.moved,
    start: reset,
    refresh: () => void load(),
  });
  const here = settled(() => items() !== undefined || problem() !== undefined);
  return {
    items: () => items() ?? [],
    more,
    problem,
    retrying,
    loadingMore,
    status: () =>
      !here()
        ? ("loading" as const)
        : items() === undefined
          ? ("error" as const)
          : ("empty" as const),
    reset,
    loadMore,
    retry() {
      retrying.set(true);
      void load();
    },
  };
}
