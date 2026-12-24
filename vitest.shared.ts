/**
 * Timeouts every package's tests use. Tests that spawn real git take 2-5s on an idle
 * machine and overrun vitest's 5s default when it is loaded.
 */
export const testTimeouts = {
  testTimeout: 30_000,
  hookTimeout: 30_000,
};
