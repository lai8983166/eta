/** What happens on the host's connections, as entries. */
import type { TransportEvent } from "@eta/server";
import type { LinkEvent } from "../machines/hub";
import type { LogInput } from "./store";

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/**
 * A client that comes is noise until one keeps coming back, so it is a debug entry. A refused call
 * is usually the client asking for what cannot be done, so neither it nor a close is a problem.
 */
export function transportEntry(event: TransportEvent): LogInput {
  switch (event.kind) {
    case "opened":
      return {
        level: "debug",
        source: "client",
        message: "a client connected",
        attributes: { socket: event.socket, clients: event.clients },
      };
    case "closed":
      return {
        level: "info",
        source: "client",
        message: `a client disconnected after ${seconds(event.durationMs)} (${[event.code, event.reason].filter(Boolean).join(" ")})`,
        attributes: {
          socket: event.socket,
          code: event.code,
          clients: event.clients,
        },
      };
    case "failed":
      return {
        level: "info",
        source: "call",
        message: `${event.target}.${event.action} failed: ${event.error}`,
        attributes: {
          socket: event.socket,
          durationMs: Math.round(event.durationMs),
        },
      };
  }
}

/** A machine's link, which a daemon behind it lives or goes quiet by. */
export function linkEntry(event: LinkEvent, name: string): LogInput {
  return {
    level: "info",
    source: "machine",
    message: event.online
      ? `${name} is online`
      : `${name} went offline: ${event.reason}`,
    attributes: {
      machine: event.machineId,
      ...(event.online || event.code === undefined ? {} : { code: event.code }),
    },
  };
}
