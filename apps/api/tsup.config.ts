import { defineConfig } from 'tsup';

// One image, three entrypoints: the API server, the background worker and the
// one-shot migration runner. Workspace packages are bundled in; npm deps stay external.
export default defineConfig({
  entry: ['src/server.ts', 'src/worker.ts', 'src/migrate.ts'],
  format: 'esm',
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/^@photos\//],
});
