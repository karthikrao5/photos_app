'use client';

import { errorMessage } from '@photos/api-client';
import type { ItemDetail } from '@photos/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/browser-api';

/**
 * What photo analysis suggests for this photo (ADR-0015, D15.3, D15.8): marked as suggestions,
 * never curated. Editors accept a tag (an ordinary, undoable tag edit) or hide it; viewers
 * see them.
 */
export function Suggestions({
  d,
  canEdit,
  onAccept,
  onUseCaption,
}: {
  d: ItemDetail;
  canEdit: boolean;
  onAccept: (tag: string) => void;
  onUseCaption: (text: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [showHidden, setShowHidden] = useState(false);
  const s = d.suggestions;
  if (!s) return null;
  if (s.status === 'failed') {
    return (
      <section className="analysis-suggestions" data-testid="suggestions">
        <h4>Suggested</h4>
        <p className="muted small">This photo couldn’t be analyzed.</p>
      </section>
    );
  }
  const curated = new Set(d.curated.tags.map((t) => t.name.toLowerCase()));
  const visible = s.tags.filter((t) => !t.hidden);
  const hidden = canEdit ? s.tags.filter((t) => t.hidden) : [];
  const setHidden = async (tag: string, h: boolean) => {
    const { error } = await api.PUT('/api/suggestions/hidden', {
      body: { hash: d.hash!, tag, hidden: h },
    });
    if (error) toast({ message: errorMessage(error), tone: 'error' });
    void qc.invalidateQueries({ queryKey: ['item'] });
  };

  return (
    <section className="analysis-suggestions" data-testid="suggestions">
      <h4>
        Suggested <span className="muted small">from photo analysis</span>
      </h4>
      {visible.length > 0 && (
        <ul className="suggested-tags" aria-label="Suggested tags">
          {visible.map(({ tag }) => {
            const accepted = curated.has(tag);
            return (
              <li key={tag} className={`suggested-tag ${accepted ? 'accepted' : ''}`}>
                <span>{tag}</span>
                {canEdit && !accepted && (
                  <>
                    <button
                      type="button"
                      className="link"
                      aria-label={`Accept tag ${tag}`}
                      onClick={() => onAccept(tag)}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="link muted"
                      aria-label={`Hide suggestion ${tag}`}
                      onClick={() => setHidden(tag, true)}
                    >
                      Hide
                    </button>
                  </>
                )}
                {accepted && <span className="muted small">tagged</span>}
              </li>
            );
          })}
        </ul>
      )}
      {s.categories.length > 0 && (
        <p className="small" data-testid="suggested-categories">
          <span className="muted">Categories: </span>
          {s.categories.join(', ')}
        </p>
      )}
      {s.description && (
        <div className="small" data-testid="suggested-description">
          <p>{s.description}</p>
          {canEdit && (
            <button type="button" className="link" onClick={() => onUseCaption(s.description!)}>
              Use as caption
            </button>
          )}
        </div>
      )}
      {s.ocrText && (
        <p className="small" data-testid="suggested-text">
          <span className="muted">Text in the photo: </span>
          {s.ocrText}
        </p>
      )}
      {s.placeGuess && (
        <p className="small" data-testid="suggested-place">
          <span className="muted">Looks like: </span>
          {s.placeGuess.name}
          <span className="muted"> (a guess, not the photo’s location)</span>
        </p>
      )}
      {hidden.length > 0 && (
        <p className="small">
          <button type="button" className="link muted" onClick={() => setShowHidden((v) => !v)}>
            {showHidden ? 'Hide' : 'Show'} {hidden.length} hidden
          </button>
          {showHidden &&
            hidden.map(({ tag }) => (
              <span key={tag} className="suggested-tag hidden">
                {tag}{' '}
                <button
                  type="button"
                  className="link"
                  aria-label={`Show suggestion ${tag}`}
                  onClick={() => setHidden(tag, false)}
                >
                  Show
                </button>
              </span>
            ))}
        </p>
      )}
    </section>
  );
}
