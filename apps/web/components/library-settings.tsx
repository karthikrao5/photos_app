'use client';

import { errorMessage } from '@photos/api-client';
import type { LibrarySettings } from '@photos/shared';
import { useState } from 'react';
import { api } from '@/lib/browser-api';

const TIME_ZONES: string[] =
  typeof Intl !== 'undefined' && 'supportedValuesOf' in Intl
    ? Intl.supportedValuesOf('timeZone')
    : [];

/** Default time zone (R3) and hemisphere for seasons (R4). */
export function LibrarySettingsForm({ initial }: { initial: LibrarySettings }) {
  const [tz, setTz] = useState(initial.defaultTimeZone);
  const [hemisphere, setHemisphere] = useState(initial.hemisphere);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setStatus(null);
        const { error } = await api.PATCH('/api/settings', {
          body: { defaultTimeZone: tz.trim(), hemisphere },
        });
        setBusy(false);
        setStatus(error ? { ok: false, text: errorMessage(error) } : { ok: true, text: 'Saved.' });
      }}
    >
      <label>
        Default time zone
        <input list="settings-tz" value={tz} onChange={(e) => setTz(e.target.value)} required />
        <span className="small muted">
          Used for photos whose camera didn&apos;t record a time zone. Changing it re-sorts those
          photos.
        </span>
      </label>
      <datalist id="settings-tz">
        {TIME_ZONES.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      <label>
        Seasons
        <select
          value={hemisphere}
          onChange={(e) => setHemisphere(e.target.value as 'north' | 'south')}
        >
          <option value="north">Northern hemisphere (Summer = June to August)</option>
          <option value="south">Southern hemisphere (Summer = December to February)</option>
        </select>
        <span className="small muted">Applies to approximate dates entered from now on.</span>
      </label>
      <div className="row">
        <button type="submit" disabled={busy}>
          Save
        </button>
        {status && <span className={status.ok ? 'muted' : 'form-error'}>{status.text}</span>}
      </div>
    </form>
  );
}
