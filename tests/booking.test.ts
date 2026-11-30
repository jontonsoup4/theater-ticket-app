import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { rmSync } from "node:fs";

// Throwaway database, rebuilt from the schema on every run (path is relative to prisma/).
process.env.DATABASE_URL = "file:./test.db";
for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`prisma/test.db${suffix}`, { force: true });
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { prisma } = await import("../lib/db.ts");
const { holdSeat, holdSeats, BookingError } = await import("../lib/booking.ts");

let eventId = "";
let seatIds: string[] = [];

before(async () => {
  const theater = await prisma.theater.create({
    data: {
      slug: "test-room",
      name: "Test Room",
      layout: "{}",
      seats: {
        create: [1, 2, 3].map((number) => ({ section: "Floor", row: "A", number, x: number, y: 0, z: 4, priceTier: "STANDARD" })),
      },
    },
    include: { seats: { orderBy: { number: "asc" } } },
  });
  seatIds = theater.seats.map((s) => s.id);
  const event = await prisma.event.create({
    data: { slug: "test-show", title: "Test Show", type: "play", description: "", posterColor: "#000", theaterId: theater.id },
  });
  eventId = event.id;
});

/** Each test gets its own performance, so tests can't see each other's reservations. */
async function newPerformance(): Promise<string> {
  const performance = await prisma.performance.create({
    data: { eventId, startsAt: new Date(Date.now() + 86_400_000) },
  });
  return performance.id;
}

after(() => prisma.$disconnect());

test("two concurrent holds on the same seat: exactly one succeeds", async () => {
  const performanceId = await newPerformance();
  const [seatId] = seatIds;
  const results = await Promise.allSettled([
    holdSeat(performanceId, seatId, "session-alice"),
    holdSeat(performanceId, seatId, "session-bob"),
  ]);

  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  assert.equal(won.length, 1, "exactly one hold should succeed");
  assert.equal(lost.length, 1, "exactly one hold should fail");

  const reason = (lost[0] as PromiseRejectedResult).reason;
  assert.ok(reason instanceof BookingError, `expected BookingError, got: ${reason}`);
  assert.equal(reason.status, 409);

  assert.equal(await prisma.reservation.count({ where: { performanceId, seatId } }), 1);
});

test("a multi-seat hold with one taken seat fails without holding any of the others", async () => {
  const performanceId = await newPerformance();
  const [first, middle, last] = seatIds;
  await holdSeat(performanceId, middle, "session-bob");

  await assert.rejects(holdSeats(performanceId, [first, middle, last], "session-alice"), (error: unknown) => {
    assert.ok(error instanceof BookingError, `expected BookingError, got: ${error}`);
    assert.equal(error.status, 409);
    assert.deepEqual(error.details.takenSeatIds, [middle]);
    return true;
  });

  // Nothing of Alice's was written; Bob's hold is untouched.
  assert.equal(await prisma.reservation.count({ where: { performanceId, sessionId: "session-alice" } }), 0);
  const remaining = await prisma.reservation.findMany({ where: { performanceId } });
  assert.deepEqual(
    remaining.map((r) => [r.seatId, r.sessionId]),
    [[middle, "session-bob"]],
  );

  // Once the conflict is gone, the same request holds all three seats together.
  await prisma.reservation.deleteMany({ where: { performanceId } });
  const held = await holdSeats(performanceId, [first, middle, last], "session-alice");
  assert.deepEqual(held.map((s) => s.id).sort(), [first, middle, last].sort());
  assert.ok(held.every((s) => s.status === "held" && s.mine));
});
