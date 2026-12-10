'use client';

import { errorMessage } from '@photos/api-client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/browser-api';

type Status = NonNullable<Awaited<ReturnType<typeof load>>>;
const load = async () => (await api.GET('/api/analysis', { cache: 'no-store' })).data;

/**
 * Photo analysis in Settings (ADR-0015): the model service, progress and this month’s
 * allowance for editors; the switch and Re-analyze for admins (D15.6–D15.8).
 */
export function AnalysisSettings({ admin }: { admin: boolean }) {
  const [s, setS] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = useCallback(async () => setS((await load()) ?? null), []);

  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  if (!s) return <p className="muted">Loading…</p>;
  if (!s.service) {
    return (
      <p className="muted" data-testid="analysis-none">
        No model service is configured on this server, so photos aren’t analyzed. Everything else
        works as usual.
      </p>
    );
  }

  const { limit, used } = s.allowance;
  const act = async (fn: () => Promise<{ error?: unknown }>, ok: string) => {
    setBusy(true);
    setMessage(null);
    const { error } = await fn();
    setBusy(false);
    setMessage(error ? { ok: false, text: errorMessage(error) } : { ok: true, text: ok });
    await refresh();
  };

  return (
    <div className="stack" data-testid="analysis-settings">
      <p className="muted small" data-testid="analysis-service">
        {s.service.hosting === 'hosted'
          ? `Photos are sent to a hosted model service (${s.service.model}) to be described.`
          : `Photos are described by a model service run with this installation (${s.service.model}).`}
      </p>
      {admin && (
        <label className="row">
          <input
            type="checkbox"
            checked={s.enabled}
            disabled={busy}
            data-testid="analysis-enabled"
            onChange={async (e) => {
              const enabled = e.target.checked;
              if (
                !enabled &&
                !confirm(
                  'Switch photo analysis off? Suggested tags, categories, descriptions and text found in photos are deleted. Tags you accepted stay.',
                )
              ) {
                return;
              }
              await act(
                () => api.PUT('/api/analysis', { body: { enabled } }),
                enabled ? 'Analysis is on.' : 'Analysis is off; its results were deleted.',
              );
            }}
          />
          Analyze photos in this library
        </label>
      )}
      {s.enabled ? (
        <>
          <p data-testid="analysis-progress">
            {s.done.toLocaleString()} of {s.total.toLocaleString()} photos analyzed
            {s.waiting ? `, ${s.waiting.toLocaleString()} waiting` : ''}
            {s.failed ? `, ${s.failed.toLocaleString()} couldn’t be analyzed` : ''}.
          </p>
          <p className="small" data-testid="analysis-allowance">
            This month: {used.toLocaleString()}
            {limit === null ? ' analyses (no limit)' : ` of ${limit.toLocaleString()} analyses`}.
            {s.waitingForAllowance
              ? ` ${s.waitingForAllowance.toLocaleString()} photos wait for next month’s allowance.`
              : ''}
          </p>
        </>
      ) : (
        <p className="muted" data-testid="analysis-off">
          Analysis is off for this library.
        </p>
      )}
      {admin && s.enabled && (
        <div className="row">
          <button
            type="button"
            disabled={busy}
            data-testid="analysis-reanalyze"
            onClick={() => {
              if (
                !confirm(
                  'Analyze every photo again with the current model? This counts against the monthly allowance. Hidden suggestions stay hidden.',
                )
              ) {
                return;
              }
              void act(
                () => api.POST('/api/analysis/reanalyze'),
                'Re-analysis started; it runs in the background.',
              );
            }}
          >
            Re-analyze library
          </button>
        </div>
      )}
      {message && (
        <p className={message.ok ? 'muted small' : 'error small'} role="status">
          {message.text}
        </p>
      )}
    </div>
  );
}
