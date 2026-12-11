'use client';

import { describeFilter, isSentence, parseSearch, quoteValue } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/browser-api';
import { activeSuggest, compose, splitQuery } from '@/lib/search-chips';
import { useLibrary } from '@/lib/use-library';

const DEBOUNCE_MS = 150;
/** A sentence is interpreted after this pause, or on Enter (plan A10). */
const SENTENCE_PAUSE_MS = 700;

/**
 * The one search box (D5.4). Finished filters turn into removable chips; tag:, person: and
 * album: autocomplete; results update as you type, on /search.
 */
export function SearchBox() {
  const router = useRouter();
  const lib = useLibrary();
  const onSearch = usePathname() === lib.href('/search');
  const params = useSearchParams();
  const urlQ = onSearch ? (params.get('q') ?? '') : '';
  const [chips, setChips] = useState<string[]>(() => splitQuery(urlQ + ' ').chips);
  const [text, setText] = useState(() => splitQuery(urlQ + ' ').text.trimEnd());
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastSent = useRef(urlQ);
  // Sentences (ADR-0016, D16.4): interpreted once, shown as "Understood as" chips.
  const [understood, setUnderstood] = useState(false);
  const [interpreting, setInterpreting] = useState(false);
  const interpTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const interpreted = useRef<string | null>(null);

  // Follow the URL (back/forward, links), but not our own debounced updates.
  useEffect(() => {
    if (urlQ === lastSent.current) return;
    lastSent.current = urlQ;
    const s = splitQuery(urlQ + ' ');
    setChips(s.chips);
    setText(s.text.trimEnd());
  }, [urlQ]);

  const go = (q: string, immediate = false) => {
    clearTimeout(timer.current);
    const run = () => {
      if (q === lastSent.current && onSearch) return;
      lastSent.current = q;
      const url = lib.href(`/search?q=${encodeURIComponent(q)}`);
      if (onSearch) router.replace(url, { scroll: false });
      else router.push(url);
    };
    if (immediate) run();
    else timer.current = setTimeout(run, DEBOUNCE_MS);
  };

  const update = (nextChips: string[], nextText: string, immediate = false) => {
    const s = splitQuery(nextText);
    const c = [...nextChips, ...s.chips];
    setChips(c);
    setText(s.text);
    const q = compose(c, s.text);
    if (q || onSearch) go(q, immediate);
    clearTimeout(interpTimer.current);
    if (isSentence(s.text)) {
      interpTimer.current = setTimeout(() => interpret(c, s.text), SENTENCE_PAUSE_MS);
    }
  };

  /** Asks the server what a sentence means; its answer replaces the sentence with chips. */
  const interpret = async (baseChips: string[], sentence: string) => {
    clearTimeout(interpTimer.current);
    const key = sentence.trim();
    if (interpreted.current === key) return;
    interpreted.current = key;
    setInterpreting(true);
    try {
      const { data } = await api.POST('/api/search/interpret', { body: { text: key } });
      // Typed on since? Then this answer is for an older sentence.
      if (!data?.query || input.current?.value.trim() !== key) return;
      const c = [...baseChips, ...splitQuery(data.query + ' ').chips];
      setChips(c);
      setText('');
      setUnderstood(true);
      go(compose(c, ''), true);
    } finally {
      setInterpreting(false);
    }
  };

  const sug = activeSuggest(text);
  const suggestions = useQuery({
    queryKey: ['search-suggest', sug?.field, sug?.prefix],
    enabled: !!sug && focused,
    staleTime: 10_000,
    queryFn: async () => {
      const { data } = await api.GET('/api/search/suggest', {
        params: { query: { field: sug!.field, prefix: sug!.prefix, limit: 8 } },
      });
      return data?.items ?? [];
    },
  });
  const options = sug && focused ? (suggestions.data ?? []) : [];
  useEffect(() => setActive(0), [sug?.field, sug?.prefix]);

  const pick = (name: string) => {
    if (!sug) return;
    const base = text.slice(0, text.length - sug.raw.length);
    const neg = sug.raw.startsWith('-') ? '-' : '';
    update(chips, `${base}${neg}${sug.raw.replace(/^-/, '').split(':')[0]}:${quoteValue(name)} `);
    input.current?.focus();
  };

  const parsedChips = useMemo(
    () => chips.map((raw) => ({ raw, filter: parseSearch(raw).filters[0]! })),
    [chips],
  );

  return (
    <div className="search-box" data-testid="search-box">
      <div className="search-field" onClick={() => input.current?.focus()}>
        {understood && chips.length > 0 && (
          <span className="muted small understood" data-testid="understood-as">
            Understood as
          </span>
        )}
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          aria-hidden
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        {parsedChips.map(({ raw, filter }, i) => (
          <span
            key={`${raw}-${i}`}
            className={`search-chip${filter.negate ? ' negated' : ''}`}
            data-testid="search-chip"
          >
            {/* Editing a chip puts it back in the box; it isn't interpreted again. */}
            <button
              type="button"
              className="chip-label"
              title="Edit"
              onClick={(e) => {
                e.stopPropagation();
                interpreted.current = null;
                setUnderstood(false);
                const rest = chips.filter((_, j) => j !== i);
                setChips(rest);
                setText(`${raw} ${text}`.trimEnd());
                input.current?.focus();
              }}
            >
              {describeFilter(filter)}
            </button>
            <button
              type="button"
              aria-label={`Remove ${describeFilter(filter)}`}
              onClick={(e) => {
                e.stopPropagation();
                update(
                  chips.filter((_, j) => j !== i),
                  text,
                  true,
                );
              }}
            >
              ×
            </button>
          </span>
        ))}
        <input
          ref={input}
          type="search"
          aria-label="Search"
          placeholder={chips.length ? '' : 'Search photos, or describe them'}
          aria-busy={interpreting}
          value={text}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onChange={(e) => {
            setUnderstood(false);
            update(chips, e.target.value);
          }}
          onKeyDown={(e) => {
            if (options.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault();
              setActive(
                (a) => (a + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length,
              );
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (options.length) pick(options[active]!.name);
              else if (isSentence(text)) void interpret(chips, text);
              else update(chips, text + ' ', true);
            } else if (e.key === 'Tab' && options.length) {
              e.preventDefault();
              pick(options[active]!.name);
            } else if (e.key === 'Backspace' && text === '' && chips.length) {
              update(chips.slice(0, -1), '', true);
            } else if (e.key === 'Escape') {
              if (options.length) setFocused(false);
              else input.current?.blur();
            }
          }}
        />
      </div>
      {options.length > 0 && (
        <ul className="search-suggest" role="listbox" data-testid="search-suggest">
          {options.map((o, i) => (
            <li
              key={o.id}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o.name);
              }}
            >
              {o.name} {o.suggested && <span className="muted small">suggested · </span>}
              <span className="muted small">{o.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
