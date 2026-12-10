'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MemberRole } from '@photos/shared';
import { type ReactNode, useState } from 'react';
import { RoleProvider } from '@/lib/role';
import { PrefsProvider } from './prefs';
import { LibraryVersionProvider, ToastProvider } from './toasts';

export function Providers({ children, role }: { children: ReactNode; role: MemberRole }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <RoleProvider role={role}>
        <LibraryVersionProvider>
          <PrefsProvider>
            <ToastProvider>{children}</ToastProvider>
          </PrefsProvider>
        </LibraryVersionProvider>
      </RoleProvider>
    </QueryClientProvider>
  );
}
