'use client';

import type { MemberRole } from '@photos/shared';
import { createContext, type ReactNode, useContext } from 'react';

const RANK: Record<MemberRole, number> = { viewer: 0, editor: 1, admin: 2 };

const RoleContext = createContext<MemberRole>('viewer');

/** The signed-in account's role in the library being viewed (ADR-0013, D13.1). */
export function RoleProvider({ role, children }: { role: MemberRole; children: ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}

export function useRole(): MemberRole {
  return useContext(RoleContext);
}

/** Whether the role allows `needed`. Controls a role can't use aren't rendered. */
export function useCan(needed: MemberRole): boolean {
  return RANK[useRole()] >= RANK[needed];
}

/** Renders its children only for `role` and above. */
export function IfRole({ role, children }: { role: MemberRole; children: ReactNode }) {
  return useCan(role) ? <>{children}</> : null;
}
