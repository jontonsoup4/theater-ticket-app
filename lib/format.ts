// Dates are formatted on the server (in the server's time zone, assumed to be the venue's)
// and passed to client components as strings, so server and browser never disagree.

const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const full = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

export const formatDay = (d: Date) => day.format(d);
export const formatTime = (d: Date) => time.format(d);
export const formatFull = (d: Date) => full.format(d);
export const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export const EVENT_TYPE_LABEL: Record<string, string> = { play: "Play", musical: "Musical", concert: "Concert" };
