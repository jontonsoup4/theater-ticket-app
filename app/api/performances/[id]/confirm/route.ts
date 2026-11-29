import { confirmHolds } from "@/lib/booking";
import { bookingResponse } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

// POST -> book every live hold this session has on the performance
export async function POST(_request: Request, { params }: Ctx) {
  const { id } = await params;
  return bookingResponse(async (sessionId) => ({ seats: await confirmHolds(id, sessionId) }));
}
