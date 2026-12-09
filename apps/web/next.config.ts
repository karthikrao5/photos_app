import path from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  // Self-contained server bundle for the container image.
  output: 'standalone',
  // Trace files from the monorepo root so workspace packages end up in the bundle.
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  turbopack: { root: path.join(import.meta.dirname, '../..') },
  transpilePackages: ['@photos/api-client', '@photos/shared'],
  poweredByHeader: false,
  // In production the reverse proxy routes /api to the backend. In `next dev` there is no
  // proxy, so forward browser calls to the API running on the host.
  async rewrites() {
    if (process.env.NODE_ENV !== 'development') return [];
    const api = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';
    return [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
};

export default config;
