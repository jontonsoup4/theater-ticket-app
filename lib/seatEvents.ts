import { EventEmitter } from "node:events";

// In-process pub/sub for seat changes, keyed by performance id.
//
// ASSUMPTION: a single server instance. Every booking action and every SSE
// connection lives in this one Node process, so an EventEmitter is enough.
// Running several instances would need a shared bus (Redis pub/sub, Postgres
// LISTEN/NOTIFY, ...) behind the same publish/subscribe functions.

export type SeatChange = {
  seatId: string;
  status: "AVAILABLE" | "HELD" | "BOOKED";
  /** Owner of the reservation; never sent to clients as-is. */
  sessionId: string | null;
  expiresAt: string | null;
};

// Kept on globalThis so dev hot reloads and separately bundled route handlers
// share one emitter.
const globalForEvents = globalThis as unknown as { seatEmitter?: EventEmitter };
const emitter = globalForEvents.seatEmitter ?? new EventEmitter();
emitter.setMaxListeners(0); // one listener per open browser tab
globalForEvents.seatEmitter = emitter;

const channel = (performanceId: string) => `performance:${performanceId}`;

export function publishSeatChanges(performanceId: string, changes: SeatChange[]) {
  if (changes.length > 0) emitter.emit(channel(performanceId), changes);
}

export function subscribeSeatChanges(
  performanceId: string,
  listener: (changes: SeatChange[]) => void,
): () => void {
  emitter.on(channel(performanceId), listener);
  return () => {
    emitter.off(channel(performanceId), listener);
  };
}
