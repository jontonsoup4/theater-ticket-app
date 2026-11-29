import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Poster } from "@/components/Poster";
import { PerformancePicker, type PickerDay } from "@/components/PerformancePicker";
import { prisma } from "@/lib/db";
import { EVENT_TYPE_LABEL, dayKey, formatDay, formatTime } from "@/lib/format";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const event = await prisma.event.findUnique({ where: { slug }, select: { title: true } });
  return { title: event?.title ?? "Event" };
}

export default async function EventPage({ params }: Props) {
  await connection();
  const { slug } = await params;
  const now = new Date();

  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      theater: { select: { name: true, _count: { select: { seats: true } } } },
      performances: { where: { startsAt: { gt: now } }, orderBy: { startsAt: "asc" } },
    },
  });
  if (!event) notFound();

  // Seats still free per performance (bookings plus holds that haven't lapsed).
  const taken = await prisma.reservation.groupBy({
    by: ["performanceId"],
    where: {
      performanceId: { in: event.performances.map((p) => p.id) },
      OR: [{ status: "BOOKED" }, { status: "HELD", expiresAt: { gt: now } }],
    },
    _count: { _all: true },
  });
  const takenBy = new Map(taken.map((t) => [t.performanceId, t._count._all]));
  const capacity = event.theater._count.seats;

  const days: PickerDay[] = [];
  for (const p of event.performances) {
    const key = dayKey(p.startsAt);
    let day = days.find((d) => d.key === key);
    if (!day) {
      const [weekday, ...rest] = formatDay(p.startsAt).split(", ");
      day = { key, weekday, date: rest.join(", "), times: [] };
      days.push(day);
    }
    day.times.push({ id: p.id, label: formatTime(p.startsAt), seatsLeft: capacity - (takenBy.get(p.id) ?? 0) });
  }

  return (
    <div className="event-layout">
      <Poster title={event.title} type={event.type} theaterName={event.theater.name} color={event.posterColor} />
      <div className="event-details">
        <span className="eyebrow">
          {EVENT_TYPE_LABEL[event.type]} · {event.theater.name}
        </span>
        <h1>{event.title}</h1>
        <p className="description">{event.description}</p>
        <section className="panel">
          <h3 style={{ marginBottom: 12 }}>Choose a performance</h3>
          {days.length === 0 ? <p className="empty">No upcoming performances.</p> : <PerformancePicker days={days} />}
        </section>
      </div>
    </div>
  );
}
