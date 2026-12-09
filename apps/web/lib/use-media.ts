'use client';

import { useEffect, useState } from 'react';

/** Small touch screens get browsing only: mobile editing is not a goal (D1.3). */
export function useCanEdit(): boolean {
  const [can, setCan] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px) and (pointer: coarse)');
    const update = () => setCan(!mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return can;
}
