"use client";

import Link from "next/link";
import { useState } from "react";

export type PickerDay = {
  key: string;
  weekday: string;
  date: string;
  times: { id: string; label: string; seatsLeft: number }[];
};

export function PerformancePicker({ days }: { days: PickerDay[] }) {
  const [selected, setSelected] = useState(days[0]?.key);
  const day = days.find((d) => d.key === selected) ?? days[0];

  return (
    <div>
      <div className="day-strip" role="group" aria-label="Performance date">
        {days.map((d) => (
          <button key={d.key} className="day-chip" aria-pressed={d.key === day.key} onClick={() => setSelected(d.key)}>
            <span className="weekday">{d.weekday}</span>
            <span className="date">{d.date}</span>
          </button>
        ))}
      </div>
      <div className="time-list">
        {day.times.map((t) => (
          <Link key={t.id} href={`/performances/${t.id}`} className="time-slot">
            <strong>{t.label}</strong>
            <small>{t.seatsLeft > 0 ? `${t.seatsLeft} seats left` : "Sold out"}</small>
          </Link>
        ))}
      </div>
    </div>
  );
}
