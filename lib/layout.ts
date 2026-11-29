// Theater layouts are plain data. `generateSeats` is the one place that turns
// any layout into concrete seat positions; the seed and the 3D scene both rely
// on it, so no theater is ever hand-coded.
//
// Coordinate system: the stage's focal point is the origin, +y is up, and an
// un-rotated section sits on +z facing back toward the stage (-z).

export type PriceTier = "PREMIUM" | "STANDARD" | "VALUE";

export const TIER_PRICES: Record<PriceTier, number> = {
  PREMIUM: 85,
  STANDARD: 60,
  VALUE: 35,
};

export type SectionLayout = {
  name: string;
  rows: number;
  seatsPerRow: number;
  /** Seats added to each row behind the first (fans the section out). */
  rowGrowth?: number;
  /** Distance from the stage focal point to the first row. */
  distance: number;
  /** Rotation of the whole section around the stage, in degrees (0 = straight ahead). */
  angle?: number;
  /** How much rows bow away from the stage toward their ends (parabolic; 0 = straight). */
  curve?: number;
  /** Rise per row (stadium rake). */
  rake?: number;
  /** Height of the first row above the floor. */
  elevation?: number;
  /** Rendered on a raised slab with a front rail. */
  balcony?: boolean;
  seatSpacing?: number;
  rowSpacing?: number;
  tier: PriceTier;
};

export type StageLayout = {
  kind: "proscenium" | "thrust" | "floor";
  width: number;
  depth: number;
  height: number;
  /** z of the stage's center (proscenium stages sit behind the origin). */
  z: number;
};

export type TheaterLayout = {
  stage: StageLayout;
  sections: SectionLayout[];
};

export type GeneratedSeat = {
  section: string;
  row: string;
  number: number;
  x: number;
  y: number;
  z: number;
  priceTier: PriceTier;
};

const round = (n: number) => Math.round(n * 1000) / 1000;

export function rowLabel(index: number): string {
  // A..Z, then AA, BB, ... (theaters rarely go past Z in one section)
  const letter = String.fromCharCode(65 + (index % 26));
  return letter.repeat(Math.floor(index / 26) + 1);
}

export function generateSeats(layout: TheaterLayout): GeneratedSeat[] {
  const seats: GeneratedSeat[] = [];

  for (const s of layout.sections) {
    const seatSpacing = s.seatSpacing ?? 0.9;
    const rowSpacing = s.rowSpacing ?? 1.0;
    const angle = ((s.angle ?? 0) * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    for (let r = 0; r < s.rows; r++) {
      const count = s.seatsPerRow + r * (s.rowGrowth ?? 0);
      const depth = s.distance + r * rowSpacing;
      const y = (s.elevation ?? 0) + r * (s.rake ?? 0);

      for (let i = 0; i < count; i++) {
        // Local section space: u runs along the row, centered on the aisle.
        const u = (i - (count - 1) / 2) * seatSpacing;
        const localX = u;
        const localZ = depth + (s.curve ?? 0) * u * u;

        // Rotate around the stage focal point.
        seats.push({
          section: s.name,
          row: rowLabel(r),
          number: i + 1,
          x: round(localX * cos + localZ * sin),
          y: round(y),
          z: round(-localX * sin + localZ * cos),
          priceTier: s.tier,
        });
      }
    }
  }

  return seats;
}

/** Point every seat (and every "view from seat" camera) looks at. */
export function stageFocus(layout: TheaterLayout): [number, number, number] {
  return [0, layout.stage.height + 0.8, layout.stage.z / 2];
}
