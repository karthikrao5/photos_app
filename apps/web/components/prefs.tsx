'use client';

import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';

const KEY = 'photos.showRejected';
const Ctx = createContext<{ showRejected: boolean; setShowRejected: (v: boolean) => void }>({
  showRejected: false,
  setShowRejected: () => {},
});

/** The global "Show rejected" switch (D4.5), saved per browser. */
export function PrefsProvider({ children }: { children: ReactNode }) {
  const [showRejected, set] = useState(false);
  useEffect(() => set(localStorage.getItem(KEY) === '1'), []);
  const setShowRejected = (v: boolean) => {
    set(v);
    localStorage.setItem(KEY, v ? '1' : '0');
  };
  return <Ctx.Provider value={{ showRejected, setShowRejected }}>{children}</Ctx.Provider>;
}

export const useShowRejected = () => useContext(Ctx);

export function ShowRejectedToggle() {
  const { showRejected, setShowRejected } = useShowRejected();
  return (
    <label className="switch small" title="Rejected photos are hidden everywhere unless this is on">
      <input
        type="checkbox"
        checked={showRejected}
        onChange={(e) => setShowRejected(e.target.checked)}
        data-testid="show-rejected"
      />
      <span className="nav-label">Show rejected</span>
    </label>
  );
}
