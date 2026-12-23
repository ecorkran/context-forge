import * as readline from 'node:readline';
import { UserError } from './errors.js';

/**
 * Prompt user for y/N confirmation on a terminal. Returns true if confirmed.
 * With no terminal there is nobody to answer, so it throws: a command that
 * applied nothing must not exit 0. EOF (Ctrl-D) closes readline without
 * answering the question; that resolves false rather than leaving the prompt hanging.
 */
export function askConfirmation(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    return Promise.reject(
      new UserError('Nothing was applied: no terminal to confirm on. Re-run with --yes.'),
    );
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    // A promise settles once: after an answer, the close below is a no-op here.
    rl.on('close', () => resolve(false));
    rl.question(prompt, (answer) => {
      // Resolve before close(): close() emits 'close' synchronously.
      resolve(answer.trim().toLowerCase() === 'y');
      rl.close();
    });
  });
}
