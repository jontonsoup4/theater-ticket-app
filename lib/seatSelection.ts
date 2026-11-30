// Browser-side seat selection logic, kept free of React so it can be tested directly.
//
// The rule: clicking seats only changes a local selection, and previewing only moves
// the camera. Reservations are touched solely by holdSelected / release / confirm,
// which are the only code paths that call the ReservationApi.

import { effectiveStatus, type SeatState } from "./seatState.ts";

/** Most seats one visitor can select (and hold) at once. */
export const MAX_SELECTION = 8;

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; takenSeatIds: string[] };

export type ReservationApi = {
  hold(seatIds: string[]): Promise<ApiResult<{ seats: SeatState[] }>>;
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
      if (res.ok) return { ok: true, data: data as T };
      return {
        ok: false,
        error: data.error ?? "Something went wrong. Please try again.",
        takenSeatIds: Array.isArray(data.takenSeatIds) ? data.takenSeatIds : [],
      };
    } catch {
      return { ok: false, error: "Network error. Please try again.", takenSeatIds: [] };
    }
  }
  return {
    hold: (seatIds) =>
      call(`${base}/holds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seatIds }),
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
  setHolding(holding: boolean): void;
  notify(kind: "error" | "success" | "info", text: string): void;
  /** Human name for a seat, e.g. "Row C, Seat 3". */
  seatLabel(seatId: string): string;
};

export type ToggleResult = "added" | "removed" | "taken" | "yours" | "full";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A tiny store for the selection (subscribe/getSelected fit React's useSyncExternalStore) plus the page's actions. */
export function createSeatSelection(api: ReservationApi, ui: SelectionUi) {
  let selected: readonly string[] = [];
  const listeners = new Set<() => void>();
  const setSelected = (next: readonly string[]) => {
    selected = next;
    for (const listener of listeners) listener();
  };
  const without = (seatIds: readonly string[]) => selected.filter((id) => !seatIds.includes(id));
  /** Selected seats that can be held right now (the stream may have marked others taken). */
  const holdable = (states: Record<string, SeatState>, now: number) =>
    selected.filter((id) => describeSeat(states[id], now).action === "hold");

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSelected: () => selected,

    /** A click on the map: add or remove the seat from the local selection. Never calls the API. */
    toggle(seatId: string, seat: SeatState | undefined, now: number): ToggleResult {
      if (selected.includes(seatId)) {
        setSelected(without([seatId]));
        return "removed";
      }
      const { availability } = describeSeat(seat, now);
      if (availability === "held-by-you" || availability === "booked-by-you") {
        ui.notify("info", "That seat is already yours.");
        return "yours";
      }
      if (availability !== "available") {
        ui.notify("error", "That seat is taken. Try another.");
        return "taken";
      }
      if (selected.length >= MAX_SELECTION) {
        ui.notify("error", `You can select up to ${MAX_SELECTION} seats at a time.`);
        return "full";
      }
      setSelected([...selected, seatId]);
      return "added";
    },

    remove(seatId: string) {
      setSelected(without([seatId]));
    },

    /** Open the first-person view from a seat. Camera only. */
    preview(seatId: string) {
      ui.showPreview(seatId);
    },

    holdable,

    /** Hold every still-available selected seat in one all-or-nothing request. */
    async holdSelected(states: Record<string, SeatState>, now: number) {
      const seatIds = holdable(states, now);
      if (seatIds.length === 0) return ui.notify("error", "None of your selected seats are available.");

      ui.setHolding(true);
      const result = await api.hold(seatIds);
      ui.setHolding(false);

      if (result.ok) {
        ui.applySeats(result.data.seats);
        setSelected(without(seatIds));
        return ui.notify("success", `${plural(seatIds.length, "seat")} held for 2 minutes.`);
      }
      if (result.takenSeatIds.length > 0) {
        setSelected(without(result.takenSeatIds));
        const one = result.takenSeatIds.length === 1;
        const names = result.takenSeatIds.map((id) => ui.seatLabel(id)).join("; ");
        return ui.notify(
          "error",
          `${names} ${one ? "was" : "were"} just taken, so nothing was held. ` +
            `${one ? "It's" : "They've"} been removed from your selection.`,
        );
      }
      ui.notify("error", result.error);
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
      ui.notify("success", `You're booked! ${plural(result.data.seats.length, "ticket")} confirmed.`);
    },
  };
}

export type SeatSelectionStore = ReturnType<typeof createSeatSelection>;

export type SeatAvailability = "available" | "held-by-you" | "booked-by-you" | "held-by-other" | "sold";

export type SeatDescription = {
  availability: SeatAvailability;
  label: string;
  /** The reservation action this seat allows right now, or null. */
  action: "hold" | "release" | null;
};

/** How a seat is presented right now (lapsed holds count as available). */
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
