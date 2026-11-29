import Link from "next/link";
import { connection } from "next/server";
import { Poster } from "@/components/Poster";
import { prisma } from "@/lib/db";
import { EVENT_TYPE_LABEL, formatDay, formatTime } from "@/lib/format";
import { theme } from "@/theme.config";

export default async function HomePage() {
  await connection(); // render per request: "upcoming" depends on the current time
  const now = new Date();

  const events = await prisma.event.findMany({
    where: { performances: { some: { startsAt: { gt: now } } } },
    include: {
      theater: { select: { name: true } },
      performances: { where: { startsAt: { gt: now } }, orderBy: { startsAt: "asc" }, take: 1 },
    },
  });
  events.sort((a, b) => a.performances[0].startsAt.getTime() - b.performances[0].startsAt.getTime());

  return (
    <>
      <section className="hero">
        <p className="eyebrow">Now playing at {theme.shortName}</p>
        <h1>Tonight, find your seat.</h1>
        <p>Pick a show, choose a performance, then walk the house in 3D and sit wherever you like.</p>
      </section>

      {events.length === 0 ? (
        <p className="muted">No upcoming performances. Run <code>npm run db:seed</code> to load the season.</p>
      ) : (
        <div className="event-grid">
          {events.map((event) => {
            const next = event.performances[0].startsAt;
            return (
              <Link key={event.id} href={`/events/${event.slug}`} className="event-card">
                <Poster title={event.title} type={event.type} theaterName={event.theater.name} color={event.posterColor} />
                <div className="event-card-meta">
                  <strong>{event.title}</strong>
                  <span className="muted">
                    {EVENT_TYPE_LABEL[event.type]} · {event.theater.name}
                  </span>
                  <span className="muted">
                    Next: {formatDay(next)}, {formatTime(next)}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
