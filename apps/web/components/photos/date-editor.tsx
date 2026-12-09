'use client';

import type { DateInput } from '@photos/shared';
import { useState } from 'react';

type Mode = DateInput['precision'];
const MODES: { value: Mode; label: string }[] = [
  { value: 'exact', label: 'Date and time' },
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
  { value: 'season', label: 'Season' },
  { value: 'year', label: 'Year' },
  { value: 'decade', label: 'Decade' },
];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Exact or approximate dates (D3.3). `initialLocal` is 'YYYY-MM-DD HH:mm…' if known. */
export function DateEditor({
  initialLocal,
  onSave,
  onCancel,
}: {
  initialLocal: string | null;
  onSave: (d: DateInput) => void;
  onCancel: () => void;
}) {
  const init = initialLocal ?? '';
  const [mode, setMode] = useState<Mode>('exact');
  const [local, setLocal] = useState(init ? init.slice(0, 16).replace(' ', 'T') : '');
  const [day, setDay] = useState(init.slice(0, 10));
  const [year, setYear] = useState(init ? Number(init.slice(0, 4)) : new Date().getFullYear());
  const [month, setMonth] = useState(init ? Number(init.slice(5, 7)) : 1);
  const [season, setSeason] = useState<'spring' | 'summer' | 'autumn' | 'winter'>('summer');
  const [label, setLabel] = useState('');

  const build = (): DateInput | null => {
    const l = label.trim() || undefined;
    switch (mode) {
      case 'exact':
        return local ? { precision: 'exact', local, label: l } : null;
      case 'day':
        return day ? { precision: 'day', date: day, label: l } : null;
      case 'month':
        return { precision: 'month', year, month, label: l };
      case 'season':
        return { precision: 'season', year, season, label: l };
      case 'year':
        return { precision: 'year', year, label: l };
      case 'decade':
        return { precision: 'decade', year: year - (year % 10), label: l };
    }
  };

  return (
    <form
      className="date-editor stack tight"
      data-testid="date-editor"
      onSubmit={(e) => {
        e.preventDefault();
        const d = build();
        if (d) onSave(d);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onCancel();
      }}
    >
      <select
        aria-label="Date precision"
        value={mode}
        onChange={(e) => setMode(e.target.value as Mode)}
      >
        {MODES.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}
          </option>
        ))}
      </select>
      {mode === 'exact' && (
        <input
          aria-label="Date and time"
          type="datetime-local"
          step={1}
          value={local}
          onChange={(e) => setLocal(e.target.value)}
          required
        />
      )}
      {mode === 'day' && (
        <input
          aria-label="Day"
          type="date"
          value={day}
          onChange={(e) => setDay(e.target.value)}
          required
        />
      )}
      {mode === 'month' && (
        <select aria-label="Month" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
          {MONTHS.map((m, i) => (
            <option key={m} value={i + 1}>
              {m}
            </option>
          ))}
        </select>
      )}
      {mode === 'season' && (
        <select
          aria-label="Season"
          value={season}
          onChange={(e) => setSeason(e.target.value as typeof season)}
        >
          <option value="spring">Spring</option>
          <option value="summer">Summer</option>
          <option value="autumn">Autumn</option>
          <option value="winter">Winter</option>
        </select>
      )}
      {(mode === 'month' || mode === 'season' || mode === 'year' || mode === 'decade') && (
        <input
          aria-label={mode === 'decade' ? 'Any year in the decade' : 'Year'}
          type="number"
          min={1000}
          max={9999}
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
          required
        />
      )}
      {mode !== 'exact' && mode !== 'day' && (
        <input
          aria-label="Label (optional)"
          placeholder="Label (optional), shown as entered"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      )}
      <div className="row tight">
        <button type="submit">Save date</button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
