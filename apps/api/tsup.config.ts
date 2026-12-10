import { defineConfig } from 'tsup';

// One image, several entrypoints: the API server, the background worker, the one-shot
// migration runner and admin commands (cli). Workspace packages are bundled in; npm deps stay external.
export default defineConfig({
  // dev/fake-model.ts: the stand-in model service for the smoke stack (plan A2).
  entry: [
    'src/server.ts',
    'src/worker.ts',
    'src/migrate.ts',
    'src/cli.ts',
    'src/dev/fake-model.ts',
  ],
  format: 'esm',
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/^@photos\//],
});
