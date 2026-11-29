import { releaseSeat } from "@/lib/booking";
import { bookingResponse } from "@/lib/api";

type Ctx = { params: Promise<{ id: string; seatId: string }> };

// DELETE -> release this session's hold on the seat
export async function DELETE(_request: Request, { params }: Ctx) {
  const { id, seatId } = await params;
  return bookingResponse((sessionId) => releaseSeat(id, seatId, sessionId));
}
