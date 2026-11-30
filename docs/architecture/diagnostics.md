# Diagnostics

What the host logs, how long its runs took, and the export of both over OpenTelemetry. Code: `apps/eta/src/diagnostics`; types: `packages/client-contracts/src/diagnostics.ts`; UI: Settings → Logs & debugging.

## Log

`captureConsole` (`console.ts`) listens to the process's console, which every part of the host and the libraries in it report through. The console prints as before. A line's source comes from how it starts: `[cpa] …` is `cpa`, `[eta] web: …` is `web`, anything else is `host`. An `Error` among the arguments puts its stack in the entry's detail.

`main.ts` opens the log before the host, so a start that fails is in it. An uncaught error is recorded on its way to ending the process (`uncaughtExceptionMonitor`). Bun does not tell that monitor of a rejection nobody handles, so a listener throws its reason again: it is recorded by the monitor and the process ends with status 1, as it would have (with a second `unhandledRejection` listener in the process it is only recorded, since that listener already keeps the process going). Start and stop are entries as well.

A process that is killed records nothing. While a host runs, `logs.sqlite` holds a mark of it, which its stop takes away; a start that finds one records that the host before it did not stop normally and when the last entry was written, not why. A crash leaves the mark as well. A host that starts beside a running one (found by `running-host.json`) leaves the mark alone. A host made by a test keeps its own log and does not listen to the console.

**Storage**: `<data directory>/logs.sqlite`, apart from `eta.sqlite`. It is written all the time, an upgrade does not back it up, and it can be deleted while no host runs. Kept for 14 days and at most 50,000 rows each of entries and spans. A file that does not open is said on stderr, and that run's log is in memory: the log never keeps the host from starting, and a failed write never reaches whoever was logging.

**Problems** are warnings and errors grouped by fingerprint: a hash of level, source and message with addresses, quoted text, paths, ids and numbers taken out.

**Credentials** are taken out before an entry is stored (`scrub.ts`), so the panel, a copied report and the export hold the same text: the values the host knows (access token, export headers, plugin secrets, model services' keys and headers, the tokens and secrets sealed in the `credential` table) and the shapes credentials come in (`Bearer …`, `user:password@`, `token=`, `sk-…`, JWTs, `/preview/`, `/share/` and `/hooks/` tokens). It is a guard against accidents, not a boundary. Entries can contain paths and error text.

## Runs

`runTracer` (`tracer.ts`) is a session hook that listens to the session's own events, on eta's loop and on external runtimes alike. A run is one trace: `invoke_agent`, and under it a span for each model call (`chat <model>`), tool call (`execute_tool <tool>`) and compaction. Spans hold names, times, token counts and outcomes, with OpenTelemetry's `gen_ai.*` attribute names; not what was said, what a tool was given or what it answered. A tool name that is not shaped like one is `unknown`, since the model writes it. A failed run is also a log entry (`source: run`) with its trace id.

Spans are written when they end, so a run shows once it finished. A run that has started is also in `open_run` until its span is written: what the next host finds there is recorded as an entry (`source: run`) with its start, agent, session and trace id. It is not in the list of runs, since when it ended is not known. A model call is timed from its request, so the wait for the first token counts; an attempt that was interrupted or retried is a failed span of its own.

Sessions on a daemon, and the daemon's own log, are not covered: the events and the console are in that process.

## Export

`Exporter` (`exporter.ts`) posts OTLP/HTTP JSON (`otlp.ts`) to `<address>/v1/logs` and `<address>/v1/traces`, every 5 seconds when there is something to send, 200 rows at a time. It is off until the user names a collector, and starts with what is written from that moment.

- The cursor is a row id in `logs.sqlite`, so what a collector missed while it was away is sent when it is back, as far as the log reaches, and a restart loses nothing. Delivery is at least once: a batch whose answer was lost is sent again.
- `400`, `413` and `422` drop the batch. Any other failure keeps it and is tried again, up to 5 minutes apart. A request has 10 seconds; redirects are refused, so headers go to the named address only.
- Headers (an authorization, a tenant) are sealed in the `credential` table (`integration = 'diagnostics'`). They belong to the address: one of another origin removes them, and none is taken before there is an address. The wire says their names.
- A failed export is the `export.error` of the `status` section, never a log entry: that entry would be the next thing to export.
- The resource is `service.name=eta-host`, the version, the OS and a random instance id; no host name or user.
- `OTEL_*` environment variables are not read: the user's shell may carry them for other tools.

The encoding is written here rather than taken from the OpenTelemetry SDK: the SDK queues in memory, and this reads a queue that is already on disk.

## Wire

Target `diagnostics`. Sections: `settings` (export settings, header names) and `status` (newest ids, errors of the last 24 hours, size, export status). Entries are not state: they are read by calls, a page at a time, and the newest ids say when there is something to read.

| action          | does                                                             |
| --------------- | ---------------------------------------------------------------- |
| `logs`          | entries by level, text or fingerprint, newest first              |
| `problems`      | grouped warnings and errors                                      |
| `runs`, `trace` | finished runs; one run's spans and entries                       |
| `report`        | build, system, failed plugins and the latest 50 warnings as text |
| `clear`         | delete every entry and span                                      |
| `setExport`     | change the export; `invalid_endpoint: …` for a bad address       |
| `setHeader`     | set or remove one header; `invalid_header: …`                    |
| `testExport`    | send one entry now                                               |
