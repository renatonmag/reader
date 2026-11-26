import { defineConfig } from 'vitest/config'

// Server-side tests (F3). Integration tests need the local Supabase stack
// (`npm run db:start` + `npx supabase migration up`) and the `git` binary.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      INGEST_ALLOW_HOSTS: '127.0.0.1:4801',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    },
  },
})
