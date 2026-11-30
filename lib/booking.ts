// All seat-booking rules live here. Route handlers only translate HTTP to
// these calls and BookingError to status codes.
//
// Double-booking is prevented by the database: Reservation has
// UNIQUE(performanceId, seatId), so of two concurrent inserts for the same seat
// exactly one can commit. A multi-seat hold is one transaction, so a conflict on
// any seat rolls back all of them. (The check inside that transaction only exists
// to report *which* seats were taken.) Expired holds are deleted lazily, in the
// same transaction as the insert, so a lapsed hold never blocks a seat.

import { Prisma } from "@prisma/client";
import { prisma } from "./db.ts";
import { publishSeatChanges, type SeatChange } from "./seatEvents.ts";
import { toSeatState, type SeatState } from "./seatState.ts";

export const HOLD_MS = 2 * 60 * 1000;

/** Most seats one hold request may cover (matches the client's selection limit). */
export const MAX_SEATS_PER_HOLD = 8;

export class BookingError extends Error {
  readonly status: number;
  /** Extra fields for the JSON error body, e.g. { takenSeatIds }. */
  readonly details: Record<string, unknown>;
  constructor(status: number, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** Lapsed holds for one performance. Run first in each transaction: as a write it also takes SQLite's write lock up front. */
const deleteExpiredHolds = (tx: Prisma.TransactionClient | typeof prisma, performanceId: string, now: Date) =>
  tx.reservation.deleteMany({ where: { performanceId, status: "HELD", expiresAt: { lte: now } } });

async function assertSeatsBookable(performanceId: string, seatIds: string[], now: Date) {
  // Performances and seats never change at runtime, so these reads can sit outside the transaction.
  const performance = await prisma.performance.findUnique({
    where: { id: performanceId },
    select: { startsAt: true, event: { select: { theaterId: true } } },
  });
  if (!performance) throw new BookingError(404, "Performance not found.");
  if (performance.startsAt <= now) throw new BookingError(410, "This performance has already started.");

  const inTheater = await prisma.seat.count({
    where: { id: { in: seatIds }, theaterId: performance.event.theaterId },
  });
  if (inTheater !== seatIds.length) throw new BookingError(404, "Some of those seats are not in this theater.");
}

/** Seats among `seatIds` that someone else holds (unexpired) or has booked. */
async function seatsTakenByOthers(
  db: Prisma.TransactionClient | typeof prisma,
  performanceId: string,
  seatIds: string[],
  sessionId: string,
  now: Date,
): Promise<string[]> {
  const rows = await db.reservation.findMany({
    where: {
      performanceId,
      seatId: { in: seatIds },
      sessionId: { not: sessionId },
      OR: [{ status: "BOOKED" }, { status: "HELD", expiresAt: { gt: now } }],
    },
    select: { seatId: true },
  });
  return rows.map((r) => r.seatId);
}

const takenError = (takenSeatIds: string[]) =>
  new BookingError(409, "Some of those seats were just taken, so none were held.", { takenSeatIds });

/**
 * Hold several seats for 2 minutes, all-or-nothing, in ONE transaction.
 * Throws BookingError(409, { takenSeatIds }) if any seat is held or booked by someone else;
 * in that case nothing is held. Seats this session already holds are kept as they are.
 */
export async function holdSeats(
  performanceId: string,
  requestedSeatIds: string[],
  sessionId: string,
  now = new Date(),
): Promise<SeatState[]> {
  const seatIds = [...new Set(requestedSeatIds)];
  if (seatIds.length === 0) throw new BookingError(400, "Pick at least one seat.");
  if (seatIds.length > MAX_SEATS_PER_HOLD) {
    throw new BookingError(400, `You can hold up to ${MAX_SEATS_PER_HOLD} seats at once.`);
  }
  await assertSeatsBookable(performanceId, seatIds, now);
  const expiresAt = new Date(now.getTime() + HOLD_MS);

  let created: string[];
  let alreadyMine: ReservationRow[];
  try {
    [created, alreadyMine] = await prisma.$transaction(
      async (tx) => {
        // A write first, so this transaction owns SQLite's write lock before it reads.
        await deleteExpiredHolds(tx, performanceId, now);
        // Under that lock no other booking can commit, so this tells us exactly which seats conflict.
        const taken = await seatsTakenByOthers(tx, performanceId, seatIds, sessionId, now);
        if (taken.length > 0) throw takenError(taken);

        const mine = await tx.reservation.findMany({ where: { performanceId, sessionId, seatId: { in: seatIds } } });
        const toCreate = seatIds.filter((id) => !mine.some((r) => r.seatId === id));
        // UNIQUE(performanceId, seatId) is still the final guard: any conflicting insert
        // raises P2002 here and rolls back every seat in this request.
        await tx.reservation.createMany({
          data: toCreate.map((seatId) => ({ performanceId, seatId, sessionId, status: "HELD", expiresAt })),
        });
        return [toCreate, mine] as const;
      },
      // SQLite allows one writer at a time; give queued transactions room to wait.
      { maxWait: 10_000, timeout: 10_000 },
    );
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    throw takenError(await seatsTakenByOthers(prisma, performanceId, seatIds, sessionId, now));
  }

  const changes: SeatChange[] = created.map((seatId) => ({
    seatId,
    status: "HELD",
    sessionId,
    expiresAt: expiresAt.toISOString(),
  }));
  publishSeatChanges(performanceId, changes);
  return [...changes, ...alreadyMine.map(toChange)].map((c) => toSeatState(c, sessionId));
}

/** Single-seat convenience wrapper around holdSeats. */
export async function holdSeat(performanceId: string, seatId: string, sessionId: string, now = new Date()): Promise<SeatState> {
  const [state] = await holdSeats(performanceId, [seatId], sessionId, now);
  return state;
}

/** Drop this session's hold on a seat. Idempotent; never touches bookings or other sessions' holds. */
export async function releaseSeat(performanceId: string, seatId: string, sessionId: string): Promise<void> {
  const { count } = await prisma.reservation.deleteMany({
    where: { performanceId, seatId, sessionId, status: "HELD" },
  });
  if (count > 0) {
    publishSeatChanges(performanceId, [{ seatId, status: "AVAILABLE", sessionId: null, expiresAt: null }]);
  }
}

/** Turn every live hold this session has on the performance into a booking. */
export async function confirmHolds(
  performanceId: string,
  sessionId: string,
  now = new Date(),
): Promise<SeatState[]> {
  const seatIds = await prisma.$transaction(
    async (tx) => {
      await deleteExpiredHolds(tx, performanceId, now);
      const holds = await tx.reservation.findMany({
        where: { performanceId, sessionId, status: "HELD" },
        select: { id: true, seatId: true },
      });
      if (holds.length === 0) {
        throw new BookingError(409, "You have no seats on hold (holds last 2 minutes). Please pick your seats again.");
      }
      await tx.reservation.updateMany({
        where: { id: { in: holds.map((h) => h.id) } },
        data: { status: "BOOKED", expiresAt: null },
      });
      return holds.map((h) => h.seatId);
    },
    // SQLite allows one writer at a time; give queued transactions room to wait.
    { maxWait: 10_000, timeout: 10_000 },
  );

  const changes: SeatChange[] = seatIds.map((seatId) => ({ seatId, status: "BOOKED", sessionId, expiresAt: null }));
  publishSeatChanges(performanceId, changes);
  return changes.map((c) => toSeatState(c, sessionId));
}

export async function performanceExists(performanceId: string): Promise<boolean> {
  return (await prisma.performance.count({ where: { id: performanceId } })) > 0;
}

/** Every seat in the performance's theater with its current status, as seen by `sessionId`. */
export async function getSeatSnapshot(
  performanceId: string,
  sessionId: string | null,
  now = new Date(),
): Promise<SeatState[] | null> {
  const performance = await prisma.performance.findUnique({
    where: { id: performanceId },
    select: { event: { select: { theaterId: true } } },
  });
  if (!performance) return null;

  const [seats, reservations] = await Promise.all([
    prisma.seat.findMany({ where: { theaterId: performance.event.theaterId }, select: { id: true } }),
    prisma.reservation.findMany({
      where: {
        performanceId,
        OR: [{ status: "BOOKED" }, { status: "HELD", expiresAt: { gt: now } }],
      },
    }),
  ]);

  const bySeat = new Map(reservations.map((r) => [r.seatId, r]));
  return seats.map(({ id }) => {
    const r = bySeat.get(id);
    return r
      ? toSeatState(toChange(r), sessionId)
      : { id, status: "available", mine: false, expiresAt: null };
  });
}

type ReservationRow = { seatId: string; status: string; sessionId: string; expiresAt: Date | null };

function toChange(r: ReservationRow): SeatChange {
  return {
    seatId: r.seatId,
    status: r.status === "BOOKED" ? "BOOKED" : "HELD",
    sessionId: r.sessionId,
    expiresAt: r.expiresAt?.toISOString() ?? null,
  };
}
