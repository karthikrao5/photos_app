'use client';

import { errorMessage } from '@photos/api-client';
import { quoteValue } from '@photos/shared';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { PeopleIcon } from '@/components/icons';
import { api } from '@/lib/browser-api';
import { useCan } from '@/lib/role';
import { useLibrary } from '@/lib/use-library';

type View = NonNullable<Awaited<ReturnType<typeof load>>>;
type Cover = View['people'][number]['cover'];
const load = async () => (await api.GET('/api/people/overview', { cache: 'no-store' })).data;

/**
 * The People view (ADR-0016, D16.2): named people with a cover face and photo count; for
 * editors, unnamed face groups to name (largest first) and "Same person?" proposals.
 */
export default function PeoplePage() {
  const lib = useLibrary();
  const editor = useCan('editor');
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => setView((await load()) ?? null), []);
  useEffect(() => void refresh(), [refresh]);

  const act = async (fn: () => Promise<{ error?: unknown }>) => {
    setError(null);
    const { error } = await fn();
    if (error) setError(errorMessage(error));
    await refresh();
  };
  const face = (cover: Cover, alt: string) =>
    cover ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={lib.api(`/faces/${cover.id}/image`)} alt={alt} width={120} height={120} />
    ) : null;

  return (
    <main className="wide" data-testid="people-view">
      <div className="page-head">
        <h1>
          <PeopleIcon size={22} /> People
        </h1>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!view ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {view.people.length === 0 ? (
            <p className="muted" data-testid="people-empty">
              No people yet. Add people to photos in the detail panel
              {editor ? ', or name the face groups below' : ''}.
            </p>
          ) : (
            <ul className="people-grid" data-testid="people-named">
              {view.people.map((p) => (
                <li key={p.id}>
                  <Link
                    href={lib.href(
                      `/search?q=${encodeURIComponent(`person:${quoteValue(p.name)}`)}`,
                    )}
                    className="person-card"
                  >
                    {face(p.cover, p.name) ??
                      (p.coverHash ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={lib.thumb(p.coverHash)} alt={p.name} width={120} height={120} />
                      ) : (
                        <span className="person-blank" />
                      ))}
                    <span className="person-name">{p.name}</span>
                    <span className="muted small">
                      {p.count.toLocaleString()} {p.count === 1 ? 'photo' : 'photos'}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {editor && view.proposals.length > 0 && (
            <section data-testid="people-proposals">
              <h2>Same person?</h2>
              <ul className="stack">
                {view.proposals.map(({ a, b }) => (
                  <li key={`${a.id}-${b.id}`} className="row proposal">
                    {face(a.cover, a.name ?? 'Unnamed')}
                    {face(b.cover, b.name ?? 'Unnamed')}
                    <span>
                      {a.name ?? 'Unnamed'} and {b.name ?? 'unnamed'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        // The named group, if any, is kept.
                        act(() =>
                          a.name || !b.name
                            ? api.POST('/api/face-groups/{id}/merge', {
                                params: { path: { id: b.id } },
                                body: { into: a.id },
                              })
                            : api.POST('/api/face-groups/{id}/merge', {
                                params: { path: { id: a.id } },
                                body: { into: b.id },
                              }),
                        )
                      }
                    >
                      Same person
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        act(() =>
                          api.POST('/api/face-proposals/dismiss', { body: { a: a.id, b: b.id } }),
                        )
                      }
                    >
                      Not the same
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {editor && view.groups.length > 0 && (
            <section data-testid="people-groups">
              <h2>Who is this?</h2>
              <ul className="people-grid">
                {view.groups.map((g) => (
                  <li key={g.id} className="person-card" data-testid="face-group">
                    {face(g.cover, 'Unnamed face')}
                    <span className="muted small">
                      {g.faceCount.toLocaleString()} {g.faceCount === 1 ? 'face' : 'faces'}
                    </span>
                    <form
                      className="stack tight"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const name = new FormData(e.currentTarget).get('name')?.toString().trim();
                        if (name) {
                          void act(() =>
                            api.PATCH('/api/face-groups/{id}', {
                              params: { path: { id: g.id } },
                              body: { name },
                            }),
                          );
                        }
                      }}
                    >
                      <input name="name" placeholder="Name" aria-label="Name" maxLength={200} />
                      <div className="row tight">
                        <button type="submit">Save</button>
                        <button
                          type="button"
                          title="Don’t show this group"
                          onClick={() =>
                            act(() =>
                              api.PATCH('/api/face-groups/{id}', {
                                params: { path: { id: g.id } },
                                body: { hidden: true },
                              }),
                            )
                          }
                        >
                          Hide
                        </button>
                      </div>
                    </form>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  );
}
