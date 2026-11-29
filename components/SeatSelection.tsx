"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TheaterLayout } from "@/lib/layout";
import { effectiveStatus, type SeatState, type StreamMessage } from "@/lib/seatState";
import type { SceneTheme } from "@/theme.config";
import type { DisplayStatus } from "./SeatMap";

// WebGL only exists in the browser.
const SeatMap = dynamic(() => import("./SeatMap").then((m) => m.SeatMap), {
  ssr: false,
  loading: () => <p className="empty" style={{ padding: 20 }}>Raising the curtain…</p>,
});

export type SeatInfo = {
  id: string;
  section: string;
  row: string;
  number: number;
  x: number;
  y: number;
  z: number;
  price: number;
};

type Props = {
  performanceId: string;
  isPast: boolean;
  seats: SeatInfo[];
  layout: TheaterLayout;
  scene: SceneTheme;
};

type Connection = "connecting" | "live" | "reconnecting" | "closed";
type Toast = { kind: "error" | "success"; text: string } | null;

const seatName = (s: SeatInfo) => `${s.section} · Row ${s.row}, Seat ${s.number}`;

export function SeatSelection({ performanceId, isPast, seats, layout, scene }: Props) {
  const [states, setStates] = useState<Record<string, SeatState>>({});
  const [connection, setConnection] = useState<Connection>("connecting");
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [toast, setToast] = useState<Toast>(null);
  const [viewSeatId, setViewSeatId] = useState<string | null>(null);

  const api = `/api/performances/${performanceId}`;
  const applySeats = (updates: SeatState[], replace = false) =>
    setStates((prev) => {
      const next = replace ? {} : { ...prev };
      for (const s of updates) next[s.id] = s;
      return next;
    });

  // Live seat updates. EventSource reconnects by itself; every (re)connect starts with a fresh snapshot.
  useEffect(() => {
    const source = new EventSource(`${api}/stream`);
    source.addEventListener("snapshot", (e) => {
      applySeats((JSON.parse(e.data) as StreamMessage).seats, true);
      setConnection("live");
    });
    source.addEventListener("changes", (e) => applySeats((JSON.parse(e.data) as StreamMessage).seats));
    source.onerror = () => setConnection(source.readyState === EventSource.CLOSED ? "closed" : "reconnecting");
    return () => source.close();
  }, [api]);

  // One clock drives hold countdowns and frees lapsed holds locally (the server sends no expiry events).
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const display = useStableArray(useMemo(() => seats.map((s) => effectiveStatus(states[s.id], now)), [seats, states, now]));
  const indexById = useMemo(() => new Map(seats.map((s, i) => [s.id, i])), [seats]);

  const myHolds = seats.filter((s, i) => display[i] === "mine" && states[s.id]?.status === "held");
  const myTickets = seats.filter((s) => states[s.id]?.mine && states[s.id]?.status === "booked");
  const holdTotal = myHolds.reduce((sum, s) => sum + s.price, 0);

  async function request(seatId: string | null, url: string, init: RequestInit) {
    if (seatId) setPending((p) => new Set(p).add(seatId));
    try {
      const res = await fetch(url, init);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setToast({ kind: "error", text: data.error ?? "Something went wrong. Please try again." });
      return res.ok ? data : null;
    } catch {
      setToast({ kind: "error", text: "Network error. Please try again." });
      return null;
    } finally {
      if (seatId)
        setPending((p) => {
          const next = new Set(p);
          next.delete(seatId);
          return next;
        });
    }
  }

  async function hold(seat: SeatInfo) {
    const data = await request(seat.id, `${api}/holds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seatId: seat.id }),
    });
    if (data) applySeats([data as SeatState]);
  }

  async function release(seat: SeatInfo) {
    const data = await request(seat.id, `${api}/holds/${seat.id}`, { method: "DELETE" });
    if (data) applySeats([{ id: seat.id, status: "available", mine: false, expiresAt: null }]);
    if (data && viewSeatId === seat.id) setViewSeatId(null);
  }

  async function confirm() {
    setConfirming(true);
    const data = (await request(null, `${api}/confirm`, { method: "POST" })) as { seats: SeatState[] } | null;
    setConfirming(false);
    if (!data) return;
    applySeats(data.seats);
    setToast({ kind: "success", text: `You're booked! ${data.seats.length} ticket${data.seats.length === 1 ? "" : "s"} confirmed.` });
  }

  function onSeatClick(index: number) {
    const seat = seats[index];
    if (isPast) return setToast({ kind: "error", text: "This performance has already started." });
    if (pending.has(seat.id)) return;
    const status = display[index];
    if (status === "available") return void hold(seat);
    if (status === "taken") return setToast({ kind: "error", text: "That seat is taken. Try another." });
    if (states[seat.id]?.status === "held") return void release(seat);
    setViewSeatId(seat.id); // clicking a seat you've already booked shows its view
  }

  const viewIndex = viewSeatId === null ? null : (indexById.get(viewSeatId) ?? null);
  const viewSeat = viewIndex === null ? null : seats[viewIndex];

  return (
    <div className="seat-layout">
      <div className="seat-map">
        <SeatMap
          seats={seats}
          display={display}
          layout={layout}
          scene={scene}
          viewSeatIndex={viewIndex}
          onSeatClick={onSeatClick}
        />
        <div className="map-overlay">
          <div className="legend">
            <span>
              <i className="swatch" style={{ background: scene.seatAvailable }} /> Available
            </span>
            <span>
              <i className="swatch" style={{ background: scene.seatMine }} /> Yours
            </span>
            <span>
              <i className="swatch" style={{ background: scene.seatTaken }} /> Taken
            </span>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {viewSeat && (
              <button className="btn btn-small" onClick={() => setViewSeatId(null)}>
                ← Overview
              </button>
            )}
            <span className="live" data-state={connection}>
              {connection === "live" ? "Live" : connection === "closed" ? "Offline" : "Connecting…"}
            </span>
          </div>
        </div>
      </div>

      <aside className="sidebar">
        {toast && (
          <div className="toast" data-kind={toast.kind} role="status">
            {toast.text}
          </div>
        )}

        {viewSeat && (
          <section className="panel">
            <p className="eyebrow" style={{ margin: 0 }}>Viewing from</p>
            <strong>{seatName(viewSeat)}</strong>
          </section>
        )}

        <section className="panel">
          <h3>Your holds</h3>
          {myHolds.length === 0 ? (
            <p className="empty">
              {isPast ? "This performance has already started." : "Click an available seat to hold it for 2 minutes."}
            </p>
          ) : (
            <ul className="seat-list">
              {myHolds.map((s) => (
                <li key={s.id}>
                  <div>
                    <div className="seat-name">
                      Row {s.row}, Seat {s.number}
                    </div>
                    <div className="seat-sub">
                      {s.section} · ${s.price} · <Countdown expiresAt={states[s.id]?.expiresAt ?? null} now={now} />
                    </div>
                  </div>
                  <div className="seat-actions">
                    <button className="btn btn-small" onClick={() => setViewSeatId(s.id)} title="View from seat">
                      View
                    </button>
                    <button className="btn btn-small" onClick={() => release(s)} disabled={pending.has(s.id)}>
                      Release
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {myHolds.length > 0 && (
            <>
              <div className="total">
                <span>Total</span>
                <span>${holdTotal}</span>
              </div>
              <button className="btn btn-primary" style={{ width: "100%" }} onClick={confirm} disabled={confirming}>
                {confirming ? "Booking…" : `Confirm ${myHolds.length} seat${myHolds.length === 1 ? "" : "s"}`}
              </button>
            </>
          )}
        </section>

        {myTickets.length > 0 && (
          <section className="panel">
            <h3>Your tickets</h3>
            <ul className="seat-list">
              {myTickets.map((s) => (
                <li key={s.id}>
                  <div>
                    <div className="seat-name">
                      Row {s.row}, Seat {s.number}
                    </div>
                    <div className="seat-sub">
                      {s.section} · ${s.price}
                    </div>
                  </div>
                  <button className="btn btn-small" onClick={() => setViewSeatId(s.id)}>
                    View
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}

function Countdown({ expiresAt, now }: { expiresAt: string | null; now: number }) {
  if (!expiresAt) return null;
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return (
    <span className="countdown" data-urgent={seconds <= 20}>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} left
    </span>
  );
}

/** Keep the previous array reference while contents are equal, so the 3D scene only recolors on real changes. */
function useStableArray(next: DisplayStatus[]): DisplayStatus[] {
  const ref = useRef(next);
  const prev = ref.current;
  if (prev.length !== next.length || prev.some((v, i) => v !== next[i])) ref.current = next;
  return ref.current;
}
