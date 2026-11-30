import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { SeatSelection, type SeatInfo } from "@/components/SeatSelection";
import { prisma } from "@/lib/db";
import { formatFull } from "@/lib/format";
import { TIER_PRICES, type PriceTier, type TheaterLayout } from "@/lib/layout";
import { theme } from "@/theme.config";

type Props = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: "Choose your seats" };

export default async function PerformancePage({ params }: Props) {
  await connection();
  const { id } = await params;

  const performance = await prisma.performance.findUnique({
    where: { id },
    include: {
      event: {
        include: {
          theater: {
            include: { seats: { orderBy: [{ section: "asc" }, { row: "asc" }, { number: "asc" }] } },
          },
        },
      },
    },
  });
  if (!performance) notFound();

  const { event } = performance;
  const { theater } = event;
  const layout = JSON.parse(theater.layout) as TheaterLayout;
  const seats: SeatInfo[] = theater.seats.map((s) => ({
    id: s.id,
    section: s.section,
    row: s.row,
    number: s.number,
    x: s.x,
    y: s.y,
    z: s.z,
    price: TIER_PRICES[s.priceTier as PriceTier],
  }));

  return (
    <>
      <div className="seat-page-header">
        <div>
          <Link href={`/events/${event.slug}`} className="eyebrow" style={{ textDecoration: "none" }}>
            ← {event.title}
          </Link>
          <h1 style={{ marginTop: 6 }}>{formatFull(performance.startsAt)}</h1>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            {theater.name} · {seats.length} seats · Click seats to select them, then hold them together
          </p>
        </div>
      </div>
      <SeatSelection
        performanceId={performance.id}
        isPast={performance.startsAt <= new Date()}
        seats={seats}
        layout={layout}
        scene={theme.scene}
      />
    </>
  );
}
