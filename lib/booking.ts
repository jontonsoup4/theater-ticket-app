// All seat-booking rules live here. Route handlers only translate HTTP to
// these calls and BookingError to status codes.
//
// Double-booking is prevented by the database, not by checks in this file:
// Reservation has UNIQUE(performanceId, seatId), so of two concurrent inserts
// for the same seat exactly one can commit. Expired holds are deleted lazily,
// in the same transaction as the insert, so a lapsed hold never blocks a seat.

import { Prisma } from "@prisma/client";
import { prisma } from "./db.ts";
import { publishSeatChanges, type SeatChange } from "./seatEvents.ts";
import { toSeatState, type SeatState } from "./seatState.ts";

export const HOLD_MS = 2 * 60 * 1000;

export class BookingError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** Lapsed holds for one performance. Run first in each transaction: as a write it also takes SQLite's write lock up front. */
const deleteExpiredHolds = (tx: Prisma.TransactionClient | typeof prisma, performanceId: string, now: Date) =>
  tx.reservation.deleteMany({ where: { performanceId, status: "HELD", expiresAt: { lte: now } } });

async function assertSeatBookable(performanceId: string, seatId: string, now: Date) {
  // Performances and seats never change at runtime, so this read can sit outside the transaction.
  const performance = await prisma.performance.findUnique({
    where: { id: performanceId },
    select: { startsAt: true, event: { select: { theaterId: true } } },
  });
  if (!performance) throw new BookingError(404, "Performance not found.");
  if (performance.startsAt <= now) throw new BookingError(410, "This performance has already started.");

  const seat = await prisma.seat.findUnique({ where: { id: seatId }, select: { theaterId: true } });
  if (!seat || seat.theaterId !== performance.event.theaterId) {
    throw new BookingError(404, "That seat is not in this theater.");
  }
}

/** Place a 2-minute hold. Throws BookingError(409) if anyone else holds or owns the seat. */
export async function holdSeat(
  performanceId: string,
  seatId: string,
  sessionId: string,
  now = new Date(),
): Promise<SeatState> {
  await assertSeatBookable(performanceId, seatId, now);
  const expiresAt = new Date(now.getTime() + HOLD_MS);

  try {
    await prisma.$transaction([
      deleteExpiredHolds(prisma, performanceId, now),
      prisma.reservation.create({
        data: { performanceId, seatId, sessionId, status: "HELD", expiresAt },
      }),
    ]);
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // Seat already reserved. If it's this session's own live hold, treat the repeat click as a no-op.
    const existing = await prisma.reservation.findUnique({
      where: { performanceId_seatId: { performanceId, seatId } },
    });
    if (existing && existing.sessionId === sessionId) {
      return toSeatState(toChange(existing), sessionId);
    }
    throw new BookingError(409, "Sorry, someone else just took that seat.");
  }

  const change: SeatChange = { seatId, status: "HELD", sessionId, expiresAt: expiresAt.toISOString() };
  publishSeatChanges(performanceId, [change]);
  return toSeatState(change, sessionId);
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
