import { defineConfig } from 'vitest/config';

// These tests run against the real property database (.env.property, refused otherwise: src/test-env.ts).
// Under a full parallel run some take longer than the 5 s default (QA JG-19), so give each 20 s.
export default defineConfig({ test: { setupFiles: ['./src/test-env.ts'], testTimeout: 20_000, hookTimeout: 30_000 } });
