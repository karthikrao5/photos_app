'use client';

import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api } from '@/lib/browser-api';

/**
 * Tags or people: chips plus an input with autocomplete (most used first).
 * Enter (or a suggestion) adds; Backspace on an empty input removes the last chip.
 */
export function ChipInput({
  kind,
  values,
  onAdd,
  onRemove,
  label,
}: {
  kind: 'tags' | 'people';
  values: { id: string; name: string }[];
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
  label: string;
}) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(-1);
  const [focused, setFocused] = useState(false);
  const listId = useId();
  const prefix = text.trim();

  const suggestions = useQuery({
    queryKey: ['suggest', kind, prefix],
    enabled: focused && prefix !== '',
    staleTime: 10_000,
    queryFn: async () => {
      const { data } = await api.GET(kind === 'tags' ? '/api/tags' : '/api/people', {
        params: { query: { prefix, limit: 8 } },
      });
      return data?.items ?? [];
    },
  });
  const have = new Set(values.map((v) => v.name.toLowerCase()));
  const options = (prefix ? (suggestions.data ?? []) : []).filter(
    (s) => !have.has(s.name.toLowerCase()),
  );

  const add = (name: string) => {
    const n = name.trim();
    if (n && !have.has(n.toLowerCase())) onAdd(n);
    setText('');
    setActive(-1);
  };

  return (
    <div className="chips" data-testid={`chips-${kind}`}>
      {values.map((v) => (
        <span key={v.id} className="chip">
          {v.name}
          <button type="button" aria-label={`Remove ${v.name}`} onClick={() => onRemove(v.name)}>
            ×
          </button>
        </span>
      ))}
      <div className="chip-input">
        <input
          aria-label={label}
          placeholder={values.length ? '' : `Add ${kind === 'tags' ? 'a tag' : 'a person'}…`}
          value={text}
          role="combobox"
          aria-expanded={focused && options.length > 0}
          aria-controls={listId}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onChange={(e) => {
            setText(e.target.value);
            setActive(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              // A suggestion picked with the arrow keys, otherwise exactly what was typed.
              add(options[active]?.name ?? text);
            } else if (e.key === 'Tab' && prefix && options[0]) {
              e.preventDefault();
              add(options[0].name);
            } else if (e.key === 'Backspace' && text === '' && values.length) {
              onRemove(values.at(-1)!.name);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(options.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(-1, a - 1));
            } else if (e.key === 'Escape') {
              (e.target as HTMLInputElement).blur();
              e.stopPropagation();
            }
            e.stopPropagation(); // keep the viewer's shortcuts out of text entry
          }}
        />
        {focused && options.length > 0 && (
          <ul className="suggestions" id={listId} role="listbox">
            {options.map((o, i) => (
              <li
                key={o.id}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'active' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(o.name);
                }}
              >
                {o.name} <span className="muted small">{o.count}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
