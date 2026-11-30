# The HomeSource Hall Arts Center: tickets & seats

Ticketing and 3D seat selection for a fictional three-stage arts center.
Next.js 16 (App Router) · SQLite via Prisma 6 · React Three Fiber + drei.

## Run it

Requires Node 22.6+ (the seed script and the test use Node's built-in TypeScript stripping).

```bash
npm install
cp .env.example .env      # DATABASE_URL="file:./dev.db"
npm run db:setup          # create the SQLite schema, then seed theaters, shows, 2 weeks of performances
npm run dev               # http://localhost:3000
```

- `npm test`: concurrency test (two simultaneous holds on one seat: exactly one wins). It uses its own `prisma/test.db`.
- `npm run db:seed`: reset the demo data (wipes all reservations). Each performance is pre-filled to a random 10–75% with demo bookings: parties of 1–6 seated side by side, clustered toward the middle of rows. They belong to a `seed-demo` session, so they show as taken for everyone.
- `npm run build && npm start`: production build.

Open the same performance in two browser windows (one private, so it gets a different session) to watch holds appear live.

## How it fits together

| Concern | Where |
| --- | --- |
| Booking rules (hold, release, confirm, snapshot) | `lib/booking.ts`: the only module that writes reservations |
| Double-booking guard | `@@unique([performanceId, seatId])` on `Reservation` in `prisma/schema.prisma` |
| Live updates | `lib/seatEvents.ts` (in-process emitter) → `app/api/performances/[id]/stream/route.ts` (SSE) |
| Layout → seat positions | `lib/layout.ts` (`generateSeats`); layouts are data in `prisma/seed.ts`, stored as JSON on `Theater` |
| 3D map | `components/SeatMap.tsx`: one `InstancedMesh` for all seats, raycast by `instanceId` |
| Branding | `theme.config.ts`: CSS variables + 3D scene colors |
| Anonymous session | `proxy.ts` (Next 16's renamed middleware) sets the `hsh_session` cookie |

**Why seats can't be double-booked:** a hold is an `INSERT` into `Reservation` inside a transaction that first deletes lapsed holds for that performance. Two concurrent inserts for the same seat both reach the database, and the unique index lets exactly one commit; the loser gets Prisma `P2002`, which becomes HTTP 409. No read-then-write check is involved, so there's no race window.

**API**

- `POST /api/performances/:id/holds` `{ seatId }` → 200 seat state, or 409 if the seat is taken
- `DELETE /api/performances/:id/holds/:seatId` → release your own hold
- `POST /api/performances/:id/confirm` → book all of your live holds for that performance
- `GET /api/performances/:id/stream` → SSE: `snapshot` on connect, then `changes`; heartbeat comment every 15 s

## Rebranding

Edit `theme.config.ts`. Venue name, logo text, tagline, palette, fonts (including an optional web-font stylesheet URL), corner radius, and every 3D color (stage, curtain, trim, risers, seat states) come from that one object. Nothing else in the app hard-codes a brand value.
