import { test } from "node:test";
import assert from "node:assert/strict";
import { createHttpReservationApi, createSeatActions, describeSeat } from "../lib/seatSelection.ts";
import type { SeatState } from "../lib/seatState.ts";

const NOW = Date.parse("2030-01-01T12:00:00Z");
const inOneMinute = new Date(NOW + 60_000).toISOString();

const SEATS: Record<string, SeatState> = {
  free: { id: "free", status: "available", mine: false, expiresAt: null },
  myHold: { id: "myHold", status: "held", mine: true, expiresAt: inOneMinute },
  myTicket: { id: "myTicket", status: "booked", mine: true, expiresAt: null },
  theirHold: { id: "theirHold", status: "held", mine: false, expiresAt: inOneMinute },
  sold: { id: "sold", status: "booked", mine: false, expiresAt: null },
};

test("previewing seats makes no reservation calls", async () => {
  // Record every request the real HTTP client would send.
  const requests: string[] = [];
  const fetchSpy = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${url}`);
    return Response.json({ id: "free", status: "held", mine: true, expiresAt: inOneMinute });
  }) as typeof fetch;

  const previewed: string[] = [];
  const actions = createSeatActions(createHttpReservationApi("perf-1", fetchSpy), {
    showPreview: (id) => previewed.push(id),
    applySeats: () => {},
    setPending: () => {},
    notify: () => {},
  });

  // Preview every kind of seat, including switching between them and re-picking one.
  for (const id of [...Object.keys(SEATS), "free"]) actions.selectSeat(id);

  assert.deepEqual(previewed, ["free", "myHold", "myTicket", "theirHold", "sold", "free"]);
  assert.deepEqual(requests, [], "previewing must not reach the booking API");

  // Only the explicit action does.
  await actions.hold("free");
  assert.deepEqual(requests, ["POST /api/performances/perf-1/holds"]);
});

test("the preview panel offers hold, release, or nothing", () => {
  const action = (id: string) => describeSeat(SEATS[id], NOW).action;
  assert.equal(action("free"), "hold");
  assert.equal(action("myHold"), "release");
  assert.equal(action("myTicket"), null);
  assert.equal(action("theirHold"), null);
  assert.equal(action("sold"), null);

  // A lapsed hold is shown as available again, without waiting for the server.
  const lapsed = { ...SEATS.theirHold, expiresAt: new Date(NOW - 1).toISOString() };
  assert.deepEqual(describeSeat(lapsed, NOW), { availability: "available", label: "Available", action: "hold" });
});
