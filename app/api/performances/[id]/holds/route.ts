import { holdSeat } from "@/lib/booking";
import { bookingResponse } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

// POST { seatId } -> 200 SeatState | 409 if the seat is taken
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { seatId?: unknown } | null;
  if (typeof body?.seatId !== "string") return Response.json({ error: "seatId is required." }, { status: 400 });
  const seatId = body.seatId;
  return bookingResponse((sessionId) => holdSeat(id, seatId, sessionId));
}
