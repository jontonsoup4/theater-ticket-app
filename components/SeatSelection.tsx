"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { TheaterLayout } from "@/lib/layout";
import { createHttpReservationApi, createSeatSelection, describeSeat, MAX_SELECTION } from "@/lib/seatSelection";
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
type Toast = { kind: "error" | "success" | "info"; text: string } | null;

const NO_SELECTION: readonly string[] = [];

export function SeatSelection({ performanceId, isPast, seats, layout, scene }: Props) {
  const [states, setStates] = useState<Record<string, SeatState>>({});
  const [connection, setConnection] = useState<Connection>("connecting");
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [holding, setHolding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [toast, setToast] = useState<Toast>(null);
  const [previewSeatId, setPreviewSeatId] = useState<string | null>(null);
  const [lookResetToken, setLookResetToken] = useState(0);

  const seatById = useMemo(() => new Map(seats.map((s) => [s.id, s])), [seats]);
  const indexById = useMemo(() => new Map(seats.map((s, i) => [s.id, i])), [seats]);

  const applySeats = useCallback(
    (updates: SeatState[], replace = false) =>
      setStates((prev) => {
        const next = replace ? {} : { ...prev };
        for (const s of updates) next[s.id] = s;
        return next;
      }),
    [],
  );

  // Selecting and previewing are local; holdSelected / release / confirm are the only calls that reserve.
  const selection = useMemo(
    () =>
      createSeatSelection(createHttpReservationApi(performanceId), {
        showPreview: setPreviewSeatId,
        applySeats,
        setPending: (seatId, isPending) =>
          setPending((prev) => {
            const next = new Set(prev);
            if (isPending) next.add(seatId);
            else next.delete(seatId);
            return next;
          }),
        setHolding,
        notify: (kind, text) => setToast({ kind, text }),
        seatLabel: (id) => {
          const s = seatById.get(id);
          return s ? `Row ${s.row}, Seat ${s.number}` : "A seat";
        },
      }),
    [performanceId, applySeats, seatById],
  );
  const selected = useSyncExternalStore(selection.subscribe, selection.getSelected, () => NO_SELECTION);

  // Live seat updates. EventSource reconnects by itself; every (re)connect starts with a fresh snapshot.
  useEffect(() => {
    const source = new EventSource(`/api/performances/${performanceId}/stream`);
    source.addEventListener("snapshot", (e) => {
      applySeats((JSON.parse(e.data) as StreamMessage).seats, true);
      setConnection("live");
    });
    source.addEventListener("changes", (e) => applySeats((JSON.parse(e.data) as StreamMessage).seats));
    source.onerror = () => setConnection(source.readyState === EventSource.CLOSED ? "closed" : "reconnecting");
    return () => source.close();
  }, [performanceId, applySeats]);

  // One clock drives hold countdowns and frees lapsed holds locally (the server sends no expiry events).
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const display = useStableArray(
    useMemo(
      () =>
        seats.map((s) => {
          const status = effectiveStatus(states[s.id], now);
          return status === "available" && selectedSet.has(s.id) ? "selected" : status;
        }),
      [seats, states, now, selectedSet],
    ),
  );

  const myHolds = seats.filter((s, i) => display[i] === "mine" && states[s.id]?.status === "held");
  const myTickets = seats.filter((s) => states[s.id]?.mine && states[s.id]?.status === "booked");
  const holdTotal = myHolds.reduce((sum, s) => sum + s.price, 0);

  const holdable = selection.holdable(states, now);
  const selectedTotal = holdable.reduce((sum, id) => sum + (seatById.get(id)?.price ?? 0), 0);

  const previewIndex = previewSeatId === null ? null : (indexById.get(previewSeatId) ?? null);
  const previewSeat = previewIndex === null ? null : seats[previewIndex];

  async function confirm() {
    setConfirming(true);
    await selection.confirm();
    setConfirming(false);
  }

  return (
    <div className="seat-layout">
      <div className="seat-map" data-mode={previewSeat ? "look" : "overview"}>
        <SeatMap
          seats={seats}
          display={display}
          layout={layout}
          scene={scene}
          previewIndex={previewIndex}
          lookResetToken={lookResetToken}
          onSeatClick={(index) => {
            const id = seats[index].id;
            selection.toggle(id, states[id], Date.now());
          }}
        />
        <div className="map-overlay">
          <div className="legend">
            <span>
              <i className="swatch" style={{ background: scene.seatAvailable }} /> Available
            </span>
            <span>
              <i className="swatch" style={{ background: scene.seatSelected }} /> Selected
            </span>
            <span>
              <i className="swatch" style={{ background: scene.seatMine }} /> Yours
            </span>
            <span>
              <i className="swatch" style={{ background: scene.seatTaken }} /> Taken
            </span>
          </div>
          <div className="map-controls">
            {previewSeat && (
              <>
                <button className="btn btn-small" onClick={() => setLookResetToken((n) => n + 1)}>
                  Look at stage
                </button>
                <button className="btn btn-small" onClick={() => setPreviewSeatId(null)}>
                  ← Back to overview
                </button>
              </>
            )}
            <span className="live" data-state={connection}>
              {connection === "live" ? "Live" : connection === "closed" ? "Offline" : "Connecting…"}
            </span>
          </div>
        </div>
        {previewSeat && <p className="look-hint">Drag to look around.</p>}
      </div>

      <aside className="sidebar">
        {toast && (
          <div className="toast" data-kind={toast.kind} role="status">
            {toast.text}
          </div>
        )}

        {previewSeat && (
          <SeatPreview seat={previewSeat} state={states[previewSeat.id]} now={now} selected={selectedSet.has(previewSeat.id)} />
        )}

        <section className="panel">
          <h3>
            Selected seats{" "}
            <span className="muted count">
              {selected.length}/{MAX_SELECTION}
            </span>
          </h3>
          {selected.length === 0 ? (
            <p className="empty">
              {isPast
                ? "This performance has already started."
                : `Click available seats to select up to ${MAX_SELECTION}, then hold them together.`}
            </p>
          ) : (
            <ul className="seat-list">
              {selected.map((id) => {
                const seat = seatById.get(id);
                if (!seat) return null;
                const available = describeSeat(states[id], now).action === "hold";
                return (
                  <li key={id} data-unavailable={!available}>
                    <div>
                      <div className="seat-name">
                        Row {seat.row}, Seat {seat.number}
                      </div>
                      <div className="seat-sub">
                        {seat.section} · ${seat.price}
                        {!available && <span className="unavailable"> · No longer available</span>}
                      </div>
                    </div>
                    <div className="seat-actions">
                      <button className="btn btn-small" onClick={() => selection.preview(id)}>
                        Preview view
                      </button>
                      <button className="btn btn-small" onClick={() => selection.remove(id)}>
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {selected.length > 0 && (
            <>
              <div className="total">
                <span>Total</span>
                <span>${selectedTotal}</span>
              </div>
              <button
                className="btn btn-primary"
                style={{ width: "100%" }}
                onClick={() => selection.holdSelected(states, Date.now())}
                disabled={holding || isPast || holdable.length === 0}
              >
                {holding
                  ? "Holding…"
                  : holdable.length === 0
                    ? "No selected seats available"
                    : `Hold ${holdable.length} selected seat${holdable.length === 1 ? "" : "s"}`}
              </button>
            </>
          )}
        </section>

        <section className="panel">
          <h3>Your holds</h3>
          {myHolds.length === 0 ? (
            <p className="empty">No seats on hold.</p>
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
                    <button className="btn btn-small" onClick={() => selection.preview(s.id)}>
                      Preview view
                    </button>
                    <button className="btn btn-small" onClick={() => selection.release(s.id)} disabled={pending.has(s.id)}>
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
                  <button className="btn btn-small" onClick={() => selection.preview(s.id)}>
                    Preview view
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

type SeatPreviewProps = { seat: SeatInfo; state: SeatState | undefined; now: number; selected: boolean };

/** Which seat the first-person view is from, and its live availability. */
function SeatPreview({ seat, state, now, selected }: SeatPreviewProps) {
  const { availability, label } = describeSeat(state, now);
  return (
    <section className="panel preview-panel">
      <p className="eyebrow">Viewing from</p>
      <h3>{seat.section}</h3>
      <dl className="seat-facts">
        <div>
          <dt>Row</dt>
          <dd>{seat.row}</dd>
        </div>
        <div>
          <dt>Seat</dt>
          <dd>{seat.number}</dd>
        </div>
        <div>
          <dt>Price</dt>
          <dd>${seat.price}</dd>
        </div>
      </dl>
      <p className="availability" data-state={availability} aria-live="polite">
        {label}
        {availability === "available" && selected && " · in your selection"}
        {availability === "held-by-you" && (
          <>
            {" · "}
            <Countdown expiresAt={state?.expiresAt ?? null} now={now} />
          </>
        )}
      </p>
    </section>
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
