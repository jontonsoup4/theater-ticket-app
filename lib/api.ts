import { BookingError } from "./booking.ts";
import { getSessionId } from "./session.ts";

/** Run a booking action for the caller's session and map BookingError to an HTTP status. */
export async function bookingResponse(action: (sessionId: string) => Promise<unknown>): Promise<Response> {
  const sessionId = await getSessionId();
  if (!sessionId) return Response.json({ error: "Missing session cookie." }, { status: 401 });
  try {
    return Response.json((await action(sessionId)) ?? { ok: true });
  } catch (e) {
    if (e instanceof BookingError) return Response.json({ ...e.details, error: e.message }, { status: e.status });
    throw e;
  }
}
