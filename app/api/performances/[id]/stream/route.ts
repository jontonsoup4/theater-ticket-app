import { getSeatSnapshot, performanceExists } from "@/lib/booking";
import { subscribeSeatChanges, type SeatChange } from "@/lib/seatEvents";
import { toSeatState, type StreamMessage } from "@/lib/seatState";
import { getSessionId } from "@/lib/session";

// Server-Sent Events: a full snapshot on connect, then only changed seats.
// Relies on the in-process emitter in lib/seatEvents.ts (single server instance).
export const runtime = "nodejs";

const HEARTBEAT_MS = 15_000;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  // A non-200 response tells EventSource to stop reconnecting.
  if (!(await performanceExists(id))) return new Response("Performance not found", { status: 404 });

  const sessionId = await getSessionId();
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const send = (msg: StreamMessage) => write(`event: ${msg.type}\ndata: ${JSON.stringify(msg)}\n\n`);
      const toStates = (changes: SeatChange[]) => changes.map((c) => toSeatState(c, sessionId));

      // Subscribe before taking the snapshot so nothing slips through the gap;
      // changes that arrive while the snapshot loads are replayed right after it.
      let queued: SeatChange[] | null = [];
      const unsubscribe = subscribeSeatChanges(id, (changes) => {
        if (queued) queued.push(...changes);
        else send({ type: "changes", seats: toStates(changes) });
      });
      const heartbeat = setInterval(() => write(": heartbeat\n\n"), HEARTBEAT_MS);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      };
      request.signal.addEventListener("abort", cleanup);

      write("retry: 3000\n\n");
      send({ type: "snapshot", seats: (await getSeatSnapshot(id, sessionId)) ?? [] });
      const backlog = queued;
      queued = null;
      if (backlog.length > 0) send({ type: "changes", seats: toStates(backlog) });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform keeps `next start`'s gzip from buffering the stream
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
