import { EVENT_TYPE_LABEL } from "@/lib/format";

type Props = { title: string; type: string; theaterName: string; color: string };

/** A typographic poster generated from the event's color: no images needed. */
export function Poster({ title, type, theaterName, color }: Props) {
  return (
    <div className="poster" style={{ "--poster": color } as React.CSSProperties}>
      <span className="poster-type">{EVENT_TYPE_LABEL[type] ?? type}</span>
      <span className="poster-title">{title}</span>
      <span className="poster-venue">at {theaterName}</span>
    </div>
  );
}
