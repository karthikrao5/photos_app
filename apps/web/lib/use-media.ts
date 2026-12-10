'use client';

import { useEffect, useState } from 'react';
import { useCan } from './role';

/**
 * Curation controls show for editors and admins (ADR-0013, D13.1), and not on phone-sized
 * touch screens, which get browsing only: mobile editing is not a goal (D1.3).
 */
export function useCanEdit(): boolean {
  const editor = useCan('editor');
  const [can, setCan] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px) and (pointer: coarse)');
    const update = () => setCan(!mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return can && editor;
}
