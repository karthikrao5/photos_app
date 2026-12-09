'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';

interface Toast {
  id: number;
  message: string;
  tone?: 'error';
  action?: { label: string; run: () => void };
  /** Stays until dismissed (e.g. "Updating 100,000 items…" while a long edit runs). */
  sticky?: boolean;
}

/** Shows a toast; returns a function that dismisses it. */
type ShowToast = (t: Omit<Toast, 'id'>) => () => void;
const ToastContext = createContext<ShowToast>(() => () => {});

/** "Updated N items · Undo" and error notices. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const show = useCallback<ShowToast>(
    (t) => {
      const id = next.current++;
      setToasts((list) => [...list.slice(-2), { ...t, id }]);
      if (!t.sticky) setTimeout(() => dismiss(id), t.action ? 10_000 : 5_000);
      return () => dismiss(id);
    },
    [dismiss],
  );
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast ${t.tone ?? ''} ${t.sticky ? 'busy' : ''}`}
            data-testid="toast"
          >
            <span>{t.message}</span>
            {t.action && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  dismiss(t.id);
                  t.action!.run();
                }}
              >
                {t.action.label}
              </button>
            )}
            <button
              type="button"
              className="link muted"
              aria-label="Dismiss"
              onClick={() => dismiss(t.id)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

/** Bumped after every change to the library, so lists can reload when it's convenient. */
const VersionContext = createContext<{ version: number; bump: () => void }>({
  version: 0,
  bump: () => {},
});

export function LibraryVersionProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const qc = useQueryClient();
  const value = useMemo(
    () => ({
      version,
      bump: () => {
        // Cached lists are stale now; open views reload when convenient, others on next visit.
        void qc.invalidateQueries({ queryKey: ['timeline-index'], refetchType: 'none' });
        setVersion((v) => v + 1);
      },
    }),
    [version, qc],
  );
  return <VersionContext.Provider value={value}>{children}</VersionContext.Provider>;
}

export const useLibraryVersion = () => useContext(VersionContext);
