import { defineConfig } from 'vitest/config';
import { testTimeouts } from '../../vitest.shared';

export default defineConfig({
  test: {
    ...testTimeouts,
    include: ['tests/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts}'],
    exclude: ['node_modules', 'dist'],
  },
});
