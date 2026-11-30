// Browser-side seat selection logic, kept free of React so it can be tested directly.
//
// The rule: picking a seat on the map only *previews* it. Reservations are touched
// solely by the explicit hold / release / confirm actions, which are the only code
// paths that call the ReservationApi.

import { effectiveStatus, type SeatState } from "./seatState.ts";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type ReservationApi = {
  hold(seatId: string): Promise<ApiResult<SeatState>>;
  release(seatId: string): Promise<ApiResult<unknown>>;
  confirm(): Promise<ApiResult<{ seats: SeatState[] }>>;
};

/** The HTTP client for the booking routes. `fetchImpl` is injectable for tests. */
export function createHttpReservationApi(performanceId: string, fetchImpl: typeof fetch = fetch): ReservationApi {
  const base = `/api/performances/${performanceId}`;
  async function call<T>(url: string, init: RequestInit): Promise<ApiResult<T>> {
    try {
      const res = await fetchImpl(url, init);
      const data = await res.json().catch(() => ({}));
      return res.ok ? { ok: true, data: data as T } : { ok: false, error: data.error ?? "Something went wrong. Please try again." };
    } catch {
      return { ok: false, error: "Network error. Please try again." };
    }
  }
  return {
    hold: (seatId) =>
      call(`${base}/holds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seatId }),
      }),
    release: (seatId) => call(`${base}/holds/${seatId}`, { method: "DELETE" }),
    confirm: () => call(`${base}/confirm`, { method: "POST" }),
  };
}

/** What the page does with results; in the app these are React state setters. */
export type SelectionUi = {
  showPreview(seatId: string): void;
  applySeats(seats: SeatState[]): void;
  setPending(seatId: string, pending: boolean): void;
  notify(kind: "error" | "success", text: string): void;
};

export function createSeatActions(api: ReservationApi, ui: SelectionUi) {
  return {
    /** A seat was picked on the map or in a list. Preview only: never reserves or releases. */
    selectSeat(seatId: string) {
      ui.showPreview(seatId);
    },

    async hold(seatId: string) {
      ui.setPending(seatId, true);
      const result = await api.hold(seatId);
      ui.setPending(seatId, false);
      if (result.ok) ui.applySeats([result.data]);
      else ui.notify("error", result.error);
    },

    async release(seatId: string) {
      ui.setPending(seatId, true);
      const result = await api.release(seatId);
      ui.setPending(seatId, false);
      if (result.ok) ui.applySeats([{ id: seatId, status: "available", mine: false, expiresAt: null }]);
      else ui.notify("error", result.error);
    },

    async confirm() {
      const result = await api.confirm();
      if (!result.ok) return ui.notify("error", result.error);
      ui.applySeats(result.data.seats);
      const n = result.data.seats.length;
      ui.notify("success", `You're booked! ${n} ticket${n === 1 ? "" : "s"} confirmed.`);
    },
  };
}

export type SeatActions = ReturnType<typeof createSeatActions>;

export type SeatAvailability = "available" | "held-by-you" | "booked-by-you" | "held-by-other" | "sold";

export type SeatDescription = {
  availability: SeatAvailability;
  label: string;
  /** The one reservation action the preview panel offers, or null when it's disabled. */
  action: "hold" | "release" | null;
};

/** How the preview panel presents a seat right now (lapsed holds count as available). */
export function describeSeat(seat: SeatState | undefined, now: number): SeatDescription {
  const status = effectiveStatus(seat, now);
  if (status === "available") return { availability: "available", label: "Available", action: "hold" };
  if (status === "mine") {
    return seat?.status === "held"
      ? { availability: "held-by-you", label: "Held by you", action: "release" }
      : { availability: "booked-by-you", label: "Booked by you", action: null };
  }
  return seat?.status === "held"
    ? { availability: "held-by-other", label: "On hold by another guest", action: null }
    : { availability: "sold", label: "Sold", action: null };
}
