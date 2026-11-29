// Seeds three theaters (from layout data), five shows, and two weeks of performances.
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

async function main() {
  // WAL lets readers (snapshots, streams) proceed while a booking transaction writes.
  await prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL;");

  await prisma.reservation.deleteMany();
  await prisma.performance.deleteMany();
  await prisma.event.deleteMany();
  await prisma.seat.deleteMany();
  await prisma.theater.deleteMany();

  const theaterIds = new Map<string, string>();
  for (const t of THEATERS) {
    const seats = generateSeats(t.layout);
    const theater = await prisma.theater.create({
      data: { slug: t.slug, name: t.name, layout: JSON.stringify(t.layout), seats: { create: seats } },
    });
    theaterIds.set(t.slug, theater.id);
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
    await prisma.event.create({
      data: {
        slug: e.slug,
        title: e.title,
        type: e.type,
        description: e.description,
        posterColor: e.posterColor,
        theaterId: theaterIds.get(e.theater)!,
        performances: { create: startTimes.map((startsAt) => ({ startsAt })) },
      },
    });
    console.log(`${e.title}: ${startTimes.length} performances`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
