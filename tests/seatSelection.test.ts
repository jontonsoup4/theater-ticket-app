import { test } from "node:test";
import assert from "node:assert/strict";
import { createHttpReservationApi, createSeatSelection, describeSeat, MAX_SELECTION, type SelectionUi } from "../lib/seatSelection.ts";
import type { SeatState } from "../lib/seatState.ts";

const NOW = Date.parse("2030-01-01T12:00:00Z");
const inOneMinute = new Date(NOW + 60_000).toISOString();

const free = (id: string): SeatState => ({ id, status: "available", mine: false, expiresAt: null });
const SEATS: Record<string, SeatState> = {
  free1: free("free1"),
  free2: free("free2"),
  free3: free("free3"),
  myHold: { id: "myHold", status: "held", mine: true, expiresAt: inOneMinute },
  myTicket: { id: "myTicket", status: "booked", mine: true, expiresAt: null },
  theirHold: { id: "theirHold", status: "held", mine: false, expiresAt: inOneMinute },
  sold: { id: "sold", status: "booked", mine: false, expiresAt: null },
};

/** The real HTTP client over a fetch spy that records each request and answers with `respond`. */
function setup(respond: (body: unknown) => Response) {
  const requests: { method: string; url: string; body: unknown }[] = [];
  const fetchSpy = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ method: init?.method ?? "GET", url: String(url), body });
    return respond(body);
  }) as typeof fetch;

  const events = { previewed: [] as string[], applied: [] as string[], notices: [] as string[] };
  const ui: SelectionUi = {
    showPreview: (id) => events.previewed.push(id),
    applySeats: (seats) => events.applied.push(...seats.map((s) => s.id)),
    setPending: () => {},
    setHolding: () => {},
    notify: (_kind, text) => events.notices.push(text),
    seatLabel: (id) => `Seat ${id}`,
  };
  const selection = createSeatSelection(createHttpReservationApi("perf-1", fetchSpy), ui);
  return { selection, requests, events };
}

test("selecting and previewing seats makes no reservation calls", async () => {
  const { selection, requests, events } = setup((body) =>
    Response.json({ seats: (body as { seatIds: string[] }).seatIds.map((id) => ({ ...free(id), status: "held", mine: true })) }),
  );
  const click = (id: string) => selection.toggle(id, SEATS[id], NOW);

  // Available seats toggle in and out of the selection.
  assert.equal(click("free1"), "added");
  assert.equal(click("free2"), "added");
  assert.equal(click("free3"), "added");
  assert.equal(click("free2"), "removed");
  // Taken seats can't be selected; your own seats aren't selectable either.
  assert.equal(click("theirHold"), "taken");
  assert.equal(click("sold"), "taken");
  assert.equal(click("myHold"), "yours");
  assert.equal(click("myTicket"), "yours");
  assert.deepEqual(selection.getSelected(), ["free1", "free3"]);

  // Previewing any seat, and removing from the list, is camera/UI only.
  for (const id of ["free1", "sold", "myHold"]) selection.preview(id);
  selection.remove("free3");
  assert.deepEqual(events.previewed, ["free1", "sold", "myHold"]);
  assert.deepEqual(selection.getSelected(), ["free1"]);

  assert.deepEqual(requests, [], "selecting/previewing must not reach the booking API");

  // Only "Hold selected seats" does, with every selected seat in one request.
  click("free2");
  await selection.holdSelected(SEATS, NOW);
  assert.deepEqual(requests, [
    { method: "POST", url: "/api/performances/perf-1/holds", body: { seatIds: ["free1", "free2"] } },
  ]);
  assert.deepEqual(events.applied, ["free1", "free2"]);
  assert.deepEqual(selection.getSelected(), [], "held seats leave the selection");
});

test(`selection stops at ${MAX_SELECTION} seats`, () => {
  const { selection } = setup(() => Response.json({}));
  const ids = Array.from({ length: MAX_SELECTION + 1 }, (_, i) => `s${i}`);
  const results = ids.map((id) => selection.toggle(id, free(id), NOW));
  assert.deepEqual(results, [...Array(MAX_SELECTION).fill("added"), "full"]);
  assert.equal(selection.getSelected().length, MAX_SELECTION);
});

test("seats the stream reports as taken are left out of the hold", async () => {
  const { selection, requests } = setup(() => Response.json({ seats: [] }));
  selection.toggle("free1", SEATS.free1, NOW);
  selection.toggle("free2", SEATS.free2, NOW);

  // Live update: someone else just held free2.
  const live = { ...SEATS, free2: { ...SEATS.theirHold, id: "free2" } };
  assert.deepEqual(selection.holdable(live, NOW), ["free1"]);
  await selection.holdSelected(live, NOW);
  assert.deepEqual(requests[0].body, { seatIds: ["free1"] });
});

test("a 409 removes the taken seats from the selection and holds nothing", async () => {
  const { selection, events } = setup(() =>
    Response.json({ error: "Some of those seats were just taken.", takenSeatIds: ["free2"] }, { status: 409 }),
  );
  for (const id of ["free1", "free2", "free3"]) selection.toggle(id, SEATS[id], NOW);

  await selection.holdSelected(SEATS, NOW);
  assert.deepEqual(selection.getSelected(), ["free1", "free3"]);
  assert.deepEqual(events.applied, [], "no seat state changes on a failed hold");
  assert.match(events.notices.at(-1)!, /Seat free2 was just taken, so nothing was held/);
});

test("describeSeat: what each seat allows", () => {
  const action = (id: string) => describeSeat(SEATS[id], NOW).action;
  assert.equal(action("free1"), "hold");
  assert.equal(action("myHold"), "release");
  assert.equal(action("myTicket"), null);
  assert.equal(action("theirHold"), null);
  assert.equal(action("sold"), null);

  // A lapsed hold is shown as available again, without waiting for the server.
  const lapsed = { ...SEATS.theirHold, expiresAt: new Date(NOW - 1).toISOString() };
  assert.deepEqual(describeSeat(lapsed, NOW), { availability: "available", label: "Available", action: "hold" });
});
