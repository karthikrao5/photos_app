'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { LibraryVersionProvider, ToastProvider } from './toasts';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <LibraryVersionProvider>
        <ToastProvider>{children}</ToastProvider>
      </LibraryVersionProvider>
    </QueryClientProvider>
  );
}
