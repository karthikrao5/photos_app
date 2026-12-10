'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { NAV_COOKIE, type NavState } from '@/lib/nav-state';
import { SidebarToggleIcon } from './icons';

const NARROW = '(max-width: 900px)';

/**
 * The library's navigation on the left. Collapsed, it's a rail of icons; the button at the top
 * expands it. On wide screens the choice is remembered. On narrow screens it's always a rail,
 * and expanding it lays it over the page until a link is chosen, Esc, or a tap outside.
 */
export function Sidebar({
  initial,
  brandHref,
  libraryName,
  nav,
  footer,
}: {
  initial: NavState;
  brandHref: string;
  libraryName: string;
  nav: ReactNode;
  footer: ReactNode;
}) {
  const [state, setState] = useState<NavState>(initial);
  const [narrow, setNarrow] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const path = usePathname();

  useEffect(() => {
    const mq = window.matchMedia(NARROW);
    const update = () => {
      setNarrow(mq.matches);
      setOverlay(false);
    };
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  useEffect(() => setOverlay(false), [path]);
  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOverlay(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay]);

  const collapsed = narrow ? !overlay : state === 'closed';
  const toggle = () => {
    if (narrow) return setOverlay(!overlay);
    const next: NavState = state === 'closed' ? 'open' : 'closed';
    setState(next);
    document.cookie = `${NAV_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  };
  const label = collapsed ? 'Expand navigation' : 'Collapse navigation';
  return (
    <>
      <aside
        className="sidebar"
        data-nav={state}
        data-overlay={overlay || undefined}
        data-testid="sidebar"
      >
        <div className="sidebar-head">
          <Link href={brandHref} className="brand" title={libraryName}>
            {libraryName}
          </Link>
          <button
            type="button"
            className="sidebar-toggle"
            onClick={toggle}
            aria-label={label}
            title={label}
            aria-expanded={!collapsed}
            data-testid="sidebar-toggle"
          >
            <SidebarToggleIcon collapsed={collapsed} />
          </button>
        </div>
        <nav className="sidebar-nav" aria-label="Library">
          {nav}
        </nav>
        <div className="sidebar-foot">{footer}</div>
      </aside>
      {overlay && (
        <>
          {/* Holds the rail's place while the sidebar is over the page, so nothing jumps. */}
          <div className="sidebar-spacer" />
          <div className="sidebar-backdrop" onClick={() => setOverlay(false)} aria-hidden />
        </>
      )}
    </>
  );
}
