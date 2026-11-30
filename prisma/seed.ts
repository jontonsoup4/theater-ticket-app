// Seeds three theaters (from layout data), five shows, two weeks of performances,
// and a random crowd of demo bookings for each performance.
// Run with `npm run db:seed`; it wipes and recreates the dev data.

import { prisma } from "../lib/db.ts";
import { generateSeats, type TheaterLayout } from "../lib/layout.ts";

const THEATERS: { slug: string; name: string; layout: TheaterLayout }[] = [
  {
    slug: "main-stage",
    name: "The Grand Proscenium",
    layout: {
      stage: { kind: "proscenium", width: 18, depth: 7, height: 1, z: -3.5 },
      sections: [
        { name: "Orchestra Front", rows: 6, seatsPerRow: 22, rowGrowth: 1, distance: 4, curve: 0.025, rake: 0.12, seatSpacing: 0.85, tier: "PREMIUM" },
        { name: "Orchestra Rear", rows: 6, seatsPerRow: 28, rowGrowth: 1, distance: 10.5, curve: 0.025, rake: 0.25, elevation: 0.8, seatSpacing: 0.85, tier: "STANDARD" },
        { name: "Balcony", rows: 3, seatsPerRow: 24, rowGrowth: 1, distance: 13, curve: 0.025, rake: 0.6, elevation: 5, rowSpacing: 1.1, seatSpacing: 0.85, balcony: true, tier: "VALUE" },
      ],
    },
  },
  {
    slug: "thrust",
    name: "The Courtyard Thrust",
    layout: {
      stage: { kind: "thrust", width: 6, depth: 8, height: 0.6, z: -1 },
      sections: [
        { name: "Center", rows: 5, seatsPerRow: 10, rowGrowth: 1, distance: 4.5, curve: 0.02, rake: 0.35, tier: "PREMIUM" },
        { name: "House Right", rows: 5, seatsPerRow: 9, distance: 4, angle: 90, curve: 0.01, rake: 0.35, tier: "STANDARD" },
        { name: "House Left", rows: 5, seatsPerRow: 9, distance: 4, angle: -90, curve: 0.01, rake: 0.35, tier: "STANDARD" },
      ],
    },
  },
  {
    slug: "black-box",
    name: "The Lantern Box",
    layout: {
      stage: { kind: "floor", width: 5, depth: 5, height: 0.05, z: 0 },
      sections: [
        { name: "South Riser", rows: 3, seatsPerRow: 5, distance: 3.5, angle: 0, rake: 0.3, seatSpacing: 0.85, tier: "STANDARD" },
        { name: "East Riser", rows: 3, seatsPerRow: 5, distance: 3.5, angle: 90, rake: 0.3, seatSpacing: 0.85, tier: "VALUE" },
        { name: "North Riser", rows: 3, seatsPerRow: 5, distance: 3.5, angle: 180, rake: 0.3, seatSpacing: 0.85, tier: "STANDARD" },
        { name: "West Riser", rows: 3, seatsPerRow: 5, distance: 3.5, angle: 270, rake: 0.3, seatSpacing: 0.85, tier: "VALUE" },
      ],
    },
  },
];

type Showtime = { days: number[]; hour: number; minute: number }; // days: 0 = Sunday

const EVENTS: {
  slug: string;
  title: string;
  type: "play" | "musical" | "concert";
  description: string;
  posterColor: string;
  theater: string;
  showtimes: Showtime[];
}[] = [
  {
    slug: "midnight-at-the-marigold",
    title: "Midnight at the Marigold",
    type: "musical",
    description:
      "A shuttered 1930s supper club gets one last night to save itself. Big band, bigger secrets, and a tap number that brings the house down.",
    posterColor: "#c2410c",
    theater: "main-stage",
    showtimes: [
      { days: [2, 3, 4, 5, 6, 0], hour: 19, minute: 30 },
      { days: [6, 0], hour: 14, minute: 0 },
    ],
  },
  {
    slug: "brass-and-starlight",
    title: "Brass & Starlight",
    type: "concert",
    description:
      "The Riverbend Symphonic Brass plays film scores and fanfares under the Grand Proscenium's restored star ceiling.",
    posterColor: "#1d4ed8",
    theater: "main-stage",
    showtimes: [{ days: [1], hour: 19, minute: 30 }],
  },
  {
    slug: "the-tempest-hours",
    title: "The Tempest Hours",
    type: "play",
    description:
      "A lighthouse keeper and her estranged son wait out a three-day storm. Staged with the audience on three sides of the Courtyard Thrust.",
    posterColor: "#0f766e",
    theater: "thrust",
    showtimes: [
      { days: [3, 4, 5, 6, 0], hour: 19, minute: 0 },
      { days: [0], hour: 15, minute: 0 },
    ],
  },
  {
    slug: "small-hours",
    title: "Small Hours",
    type: "play",
    description:
      "Four strangers, one stalled night bus, and the 2 a.m. conversations nobody plans to have. Sixty seats, no bad ones.",
    posterColor: "#7c3aed",
    theater: "black-box",
    showtimes: [{ days: [4, 5, 6], hour: 20, minute: 0 }],
  },
  {
    slug: "low-light-sessions",
    title: "Low Light Sessions",
    type: "concert",
    description: "An after-dark jazz trio residency. Candles, upright bass, and the audience on all four sides.",
    posterColor: "#be185d",
    theater: "black-box",
    showtimes: [
      { days: [0], hour: 19, minute: 0 },
      { days: [2, 3], hour: 20, minute: 0 },
    ],
  },
];

// ---------- Demo bookings ----------

// No browser ever gets this session id, so these seats show as taken for everyone.
const DEMO_SESSION = "seed-demo";
// Party sizes to draw from; repeats make couples the most common.
const PARTY_SIZES = [1, 2, 2, 2, 2, 3, 4, 4, 5, 6];
// Each performance is filled to a random share of capacity in this range.
const MIN_OCCUPANCY = 0.1;
const MAX_OCCUPANCY = 0.75;

type HouseSeat = { row: number; index: number; weight: number };
/** Seat ids grouped into rows (in seat-number order), plus how attractive each seat is. */
type House = { rows: string[][]; seats: HouseSeat[]; totalWeight: number };

/** -1 at one end of a run of n items, 0 in the middle, 1 at the other end. */
const fromCenter = (i: number, n: number) => (n <= 1 ? 0 : (i - (n - 1) / 2) / ((n - 1) / 2));

function buildHouse(layout: TheaterLayout, dbSeats: { id: string; section: string; row: string; number: number }[]): House {
  const idByKey = new Map(dbSeats.map((s) => [`${s.section}|${s.row}|${s.number}`, s.id]));
  const sectionRows = new Map(layout.sections.map((s) => [s.name, s.rows]));

  // generateSeats yields seats section by section, row by row, in seat-number order.
  const rows: string[][] = [];
  const rowMeta: { section: string; row: string; rowIndex: number }[] = [];
  for (const seat of generateSeats(layout)) {
    const last = rowMeta.at(-1);
    if (!last || last.section !== seat.section || last.row !== seat.row) {
      const rowIndex = last && last.section === seat.section ? last.rowIndex + 1 : 0;
      rowMeta.push({ section: seat.section, row: seat.row, rowIndex });
      rows.push([]);
    }
    rows[rows.length - 1].push(idByKey.get(`${seat.section}|${seat.row}|${seat.number}`)!);
  }

  // Center-of-row seats are strongly preferred; middle rows of a section mildly so.
  const seats: HouseSeat[] = [];
  rows.forEach((ids, row) => {
    const { section, rowIndex } = rowMeta[row];
    const depth = fromCenter(rowIndex, sectionRows.get(section) ?? 1);
    ids.forEach((_, index) => {
      const across = fromCenter(index, ids.length);
      seats.push({ row, index, weight: Math.exp(-3 * across ** 2) * Math.exp(-(depth ** 2)) });
    });
  });
  return { rows, seats, totalWeight: seats.reduce((sum, s) => sum + s.weight, 0) };
}

function weightedPick(house: House): HouseSeat {
  let r = Math.random() * house.totalWeight;
  for (const seat of house.seats) {
    r -= seat.weight;
    if (r <= 0) return seat;
  }
  return house.seats[house.seats.length - 1];
}

/** Seats parties side by side in a row, around a seat picked with a bias toward the middle. */
function pickDemoBookings(house: House): string[] {
  const target = Math.round(house.seats.length * (MIN_OCCUPANCY + Math.random() * (MAX_OCCUPANCY - MIN_OCCUPANCY)));
  const taken = new Set<string>();

  // A party that doesn't fit is skipped, so the attempt cap ends the loop once the middle is full.
  for (let attempt = 0; taken.size < target && attempt < target * 10; attempt++) {
    const anchor = weightedPick(house);
    const row = house.rows[anchor.row];
    const size = Math.min(PARTY_SIZES[Math.floor(Math.random() * PARTY_SIZES.length)], target - taken.size);

    // Try every run of `size` seats that includes the anchor, the one centered on it first.
    // Shuffling before the (stable) sort breaks ties randomly, so even-sized parties don't all lean left.
    const half = (size - 1) / 2;
    const offsets = Array.from({ length: size }, (_, k) => k)
      .sort(() => Math.random() - 0.5)
      .sort((a, b) => Math.abs(a - half) - Math.abs(b - half));
    for (const offset of offsets) {
      const start = anchor.index - offset;
      const run = row.slice(Math.max(start, 0), start + size);
      if (start < 0 || run.length < size || run.some((id) => taken.has(id))) continue;
      run.forEach((id) => taken.add(id));
      break;
    }
  }
  return [...taken];
}

async function main() {
  // WAL lets readers (snapshots, streams) proceed while a booking transaction writes.
  await prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL;");

  await prisma.reservation.deleteMany();
  await prisma.performance.deleteMany();
  await prisma.event.deleteMany();
  await prisma.seat.deleteMany();
  await prisma.theater.deleteMany();

  const theaters = new Map<string, { id: string; house: House }>();
  for (const t of THEATERS) {
    const seats = generateSeats(t.layout);
    const theater = await prisma.theater.create({
      data: { slug: t.slug, name: t.name, layout: JSON.stringify(t.layout), seats: { create: seats } },
      include: { seats: { select: { id: true, section: true, row: true, number: true } } },
    });
    theaters.set(t.slug, { id: theater.id, house: buildHouse(t.layout, theater.seats) });
    console.log(`${t.name}: ${seats.length} seats`);
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (const e of EVENTS) {
    const startTimes: Date[] = [];
    for (let d = 0; d < 14; d++) {
      const day = new Date(today);
      day.setDate(today.getDate() + d);
      for (const st of e.showtimes) {
        if (!st.days.includes(day.getDay())) continue;
        const startsAt = new Date(day);
        startsAt.setHours(st.hour, st.minute);
        startTimes.push(startsAt);
      }
    }
    const theater = theaters.get(e.theater)!;
    const event = await prisma.event.create({
      data: {
        slug: e.slug,
        title: e.title,
        type: e.type,
        description: e.description,
        posterColor: e.posterColor,
        theaterId: theater.id,
        performances: { create: startTimes.map((startsAt) => ({ startsAt })) },
      },
      include: { performances: { select: { id: true } } },
    });

    const capacity = theater.house.seats.length;
    const booked: number[] = [];
    for (const performance of event.performances) {
      const seatIds = pickDemoBookings(theater.house);
      await prisma.reservation.createMany({
        data: seatIds.map((seatId) => ({ performanceId: performance.id, seatId, sessionId: DEMO_SESSION, status: "BOOKED" })),
      });
      booked.push(seatIds.length);
    }
    const percents = booked.map((n) => Math.round((n / capacity) * 100));
    console.log(`${e.title}: ${startTimes.length} performances, ${Math.min(...percents)}–${Math.max(...percents)}% sold`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
