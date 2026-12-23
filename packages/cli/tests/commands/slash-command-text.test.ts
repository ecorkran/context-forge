import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMANDS = resolve(dirname(fileURLToPath(import.meta.url)), '../../commands');

describe('commands that load an instruction prompt', () => {
  it.each(['cf/build.md', 'cf/prompt.md', 'codex/cf-build/SKILL.md', 'codex/cf-prompt/SKILL.md'])(
    '%s stops only on a condition that is met',
    (file) => {
      const text = readFileSync(resolve(COMMANDS, file), 'utf-8').replace(/\s+/g, ' ');
      expect(text).toContain('stop only if that condition is actually met');
      expect(text).not.toContain('contains a STOP condition');
    },
  );
});
