import { spawn } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';

// Vitest resolves modules more leniently than Node, so check that the real entry point loads.
it('starts under plain Node', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, PORT: '0' },
  });
  let out = '';
  try {
    await new Promise<void>((resolve) => {
      child.stdout.on('data', (d) => (out += d).includes('AI 3D server') && resolve());
      child.stderr.on('data', (d) => (out += d));
      child.on('exit', () => resolve());
    });
    expect(out).toContain('AI 3D server');
  } finally {
    child.kill();
  }
}, 20_000);
