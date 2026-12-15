import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UserError, handleError, registerCrashHandlers } from '../../src/utils/errors.js';

describe('UserError', () => {
  it('has the correct name', () => {
    const err = new UserError('test message');
    expect(err.name).toBe('UserError');
    expect(err.message).toBe('test message');
  });

  it('is an instanceof Error', () => {
    const err = new UserError('test');
    expect(err).toBeInstanceOf(Error);
  });

  it('accepts optional error code', () => {
    const err = new UserError('not found', 'PROJECT_NOT_FOUND');
    expect(err.code).toBe('PROJECT_NOT_FOUND');
  });

  it('accepts optional suggestion', () => {
    const err = new UserError('bad input', 'INVALID_ARGUMENT', 'Try a number');
    expect(err.suggestion).toBe('Try a number');
  });

  it('code and suggestion are undefined when not provided', () => {
    const err = new UserError('simple error');
    expect(err.code).toBeUndefined();
    expect(err.suggestion).toBeUndefined();
  });
});

describe('handleError', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    delete process.env.CF_JSON;
    vi.restoreAllMocks();
  });

  describe('plain text mode', () => {
    it('prints UserError message without prefix', () => {
      handleError(new UserError('missing project'));
      expect(console.error).toHaveBeenCalledWith('missing project');
      expect(process.exit).toHaveBeenCalledWith(1);
    });

    it('appends suggestion to plain text UserError message', () => {
      handleError(new UserError('bad field', 'FIELD_NOT_FOUND', 'Run cf --help'));
      expect(console.error).toHaveBeenCalledWith('bad field\n  Run cf --help');
    });

    it('prints generic Error with "Error:" prefix', () => {
      handleError(new Error('something broke'));
      expect(console.error).toHaveBeenCalledWith('Error: something broke');
      expect(process.exit).toHaveBeenCalledWith(1);
    });

    it('handles non-Error values', () => {
      handleError('string error');
      expect(console.error).toHaveBeenCalledWith('Error: string error');
      expect(process.exit).toHaveBeenCalledWith(1);
    });
  });

  describe('JSON mode (CF_JSON=1)', () => {
    let stderrData: string;

    beforeEach(() => {
      stderrData = '';
      process.env.CF_JSON = '1';
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
        stderrData += String(chunk);
        return true;
      });
    });

    it('outputs structured JSON for UserError with code', () => {
      handleError(new UserError('bad arg', 'INVALID_ARGUMENT', 'Use a number'));
      const parsed = JSON.parse(stderrData.trim());
      expect(parsed.error).toBe(true);
      expect(parsed.code).toBe('INVALID_ARGUMENT');
      expect(parsed.message).toBe('bad arg');
      expect(parsed.suggestion).toBe('Use a number');
    });

    it('outputs code UNKNOWN for UserError without code', () => {
      handleError(new UserError('generic error'));
      const parsed = JSON.parse(stderrData.trim());
      expect(parsed.code).toBe('UNKNOWN');
    });

    it('outputs structured JSON for generic Error', () => {
      handleError(new Error('crash'));
      const parsed = JSON.parse(stderrData.trim());
      expect(parsed.error).toBe(true);
      expect(parsed.code).toBe('UNKNOWN');
      expect(parsed.message).toBe('crash');
    });

    it('omits suggestion when not provided', () => {
      handleError(new UserError('missing', 'MISSING_CONFIG'));
      const parsed = JSON.parse(stderrData.trim());
      expect(parsed).not.toHaveProperty('suggestion');
    });
  });
});

describe('registerCrashHandlers (#145)', () => {
  let before: { exception: Function[]; rejection: Function[] };

  beforeEach(() => {
    before = { exception: process.listeners('uncaughtException'), rejection: process.listeners('unhandledRejection') };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    for (const l of process.listeners('uncaughtException')) {
      if (!before.exception.includes(l)) process.removeListener('uncaughtException', l);
    }
    for (const l of process.listeners('unhandledRejection')) {
      if (!before.rejection.includes(l)) process.removeListener('unhandledRejection', l);
    }
    vi.restoreAllMocks();
  });

  function added(event: 'uncaughtException' | 'unhandledRejection', prior: Function[]): Function {
    const fresh = process.listeners(event).filter((l) => !prior.includes(l));
    expect(fresh).toHaveLength(1);
    return fresh[0];
  }

  it('an uncaught exception, called with Node\'s origin argument, exits 1', () => {
    registerCrashHandlers();
    added('uncaughtException', before.exception)(new Error('boom'), 'uncaughtException');
    expect(process.exit).toHaveBeenCalledWith(1);
    expect(console.error).toHaveBeenCalledWith('Error: boom');
  });

  it('an unhandled rejection, called with the rejected promise, exits 1', () => {
    registerCrashHandlers();
    const rejected = Promise.reject(new Error('nope'));
    rejected.catch(() => {});
    added('unhandledRejection', before.rejection)(new Error('nope'), rejected);
    expect(process.exit).toHaveBeenCalledWith(1);
  });
});
