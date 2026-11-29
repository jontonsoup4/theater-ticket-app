// Client-safe seat state shared by the server (snapshots/stream) and the browser.
import type { SeatChange } from "./seatEvents.ts";

export type SeatStatus = "available" | "held" | "booked";

export type SeatState = {
  id: string;
  status: SeatStatus;
  /** True when the reservation belongs to the viewer's session. */
  mine: boolean;
  /** For holds: when the hold lapses. Clients treat lapsed holds as available. */
  expiresAt: string | null;
};

export type StreamMessage =
  | { type: "snapshot"; seats: SeatState[] }
  | { type: "changes"; seats: SeatState[] };

/** Strip the owner's session id: viewers only learn whether a seat is theirs. */
export function toSeatState(change: SeatChange, viewerSessionId: string | null): SeatState {
  return {
    id: change.seatId,
    status: change.status === "AVAILABLE" ? "available" : change.status === "HELD" ? "held" : "booked",
    mine: change.sessionId !== null && change.sessionId === viewerSessionId,
    expiresAt: change.expiresAt,
  };
}

/** What a seat looks like right now, accounting for holds that lapsed without an event. */
export function effectiveStatus(seat: SeatState | undefined, now: number): "available" | "mine" | "taken" {
  if (!seat || seat.status === "available") return "available";
  if (seat.status === "held" && seat.expiresAt && Date.parse(seat.expiresAt) <= now) return "available";
  return seat.mine ? "mine" : "taken";
}
