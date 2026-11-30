import { holdSeats } from "@/lib/booking";
import { bookingResponse } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

// POST { seatIds: string[] } -> 200 { seats: SeatState[] }
//   | 409 { error, takenSeatIds } when any seat is taken (then none are held)
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { seatIds?: unknown } | null;
  const seatIds = body?.seatIds;
  if (!Array.isArray(seatIds) || seatIds.length === 0 || !seatIds.every((s) => typeof s === "string")) {
    return Response.json({ error: "seatIds must be a non-empty array of seat ids." }, { status: 400 });
  }
  return bookingResponse(async (sessionId) => ({ seats: await holdSeats(id, seatIds, sessionId) }));
}
