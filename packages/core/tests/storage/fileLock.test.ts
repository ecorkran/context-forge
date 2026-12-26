import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, utimes } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import lockfile from 'proper-lockfile';
import { withFileLock, LOCK_STALE_MS } from '../../src/storage/fileLock.js';

const FEW_RETRIES = { retries: 2, factor: 1, minTimeout: 10, maxTimeout: 10, randomize: false };

describe('withFileLock', () => {
  let tempDir: string;
  let target: string;
  let lockPath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cf-lock-test-'));
    target = join(tempDir, 'data.json');
    lockPath = `${target}.lock`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('removes the lock when the action throws, and passes the error on', async () => {
    await expect(
      withFileLock(target, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(existsSync(lockPath)).toBe(false);
  });

  it('takes over a lock left by a killed process', async () => {
    await mkdir(lockPath);
    const old = new Date(Date.now() - LOCK_STALE_MS * 2);
    await utimes(lockPath, old, old);

    await expect(withFileLock(target, async () => 'ran', FEW_RETRIES)).resolves.toBe('ran');
    expect(existsSync(lockPath)).toBe(false);
  });

  it('gives up with the lock path when another process keeps holding it', async () => {
    await mkdir(lockPath);
    const action = vi.fn(async () => 'ran');

    await expect(withFileLock(target, action, FEW_RETRIES)).rejects.toThrow(
      `Timed out waiting for the lock ${lockPath}`,
    );
    expect(action).not.toHaveBeenCalled();
  });

  it('reports a lock lost while writing instead of crashing', async () => {
    vi.spyOn(lockfile, 'lock').mockImplementation(async (_file, options) => {
      options?.onCompromised?.(new Error('taken over'));
      return async () => {};
    });

    await expect(withFileLock(target, async () => 'ran')).rejects.toThrow('Lost the lock');
  });

  it('keeps the result when only removing the lock fails', async () => {
    vi.spyOn(lockfile, 'lock').mockResolvedValue(async () => {
      throw new Error('EPERM');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(withFileLock(target, async () => 'saved')).resolves.toBe('saved');
    expect(warn).toHaveBeenCalledOnce();
  });
});
