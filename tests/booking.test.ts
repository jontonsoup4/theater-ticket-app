import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { rmSync } from "node:fs";

// Throwaway database, rebuilt from the schema on every run (path is relative to prisma/).
process.env.DATABASE_URL = "file:./test.db";
for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`prisma/test.db${suffix}`, { force: true });
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { prisma } = await import("../lib/db.ts");
const { holdSeat, BookingError } = await import("../lib/booking.ts");

let performanceId = "";
let seatId = "";

before(async () => {
  const theater = await prisma.theater.create({
    data: {
      slug: "test-room",
      name: "Test Room",
      layout: "{}",
      seats: { create: { section: "Floor", row: "A", number: 1, x: 0, y: 0, z: 4, priceTier: "STANDARD" } },
    },
    include: { seats: true },
  });
  seatId = theater.seats[0].id;
  const event = await prisma.event.create({
    data: { slug: "test-show", title: "Test Show", type: "play", description: "", posterColor: "#000", theaterId: theater.id },
  });
  const performance = await prisma.performance.create({
    data: { eventId: event.id, startsAt: new Date(Date.now() + 86_400_000) },
  });
  performanceId = performance.id;
});

after(() => prisma.$disconnect());

test("two concurrent holds on the same seat: exactly one succeeds", async () => {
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
