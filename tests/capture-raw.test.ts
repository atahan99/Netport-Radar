import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { isBuiltin } from 'module';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { binaryTrust } from '../server/capture-raw';

// Ownership checks mean nothing on Windows, and as root the temp dirs would be root-owned.
const posixUser = process.platform !== 'win32' && process.getuid?.() !== 0;

describe.runIf(posixUser)('binaryTrust (may a non-root user replace what root runs?)', () => {
  let root: string;
  let bin: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'netport-trust-'));
    mkdirSync(join(root, 'cellar', 'bin'), { recursive: true });
    mkdirSync(join(root, 'bin'));
    bin = join(root, 'cellar', 'bin', 'dumpcap');
    writeFileSync(bin, '', { mode: 0o755 });
    symlinkSync(bin, join(root, 'bin', 'dumpcap')); // Homebrew layout: bin/ links into the Cellar
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('accepts a root-owned system binary', () => {
    expect(binaryTrust('/bin/sh')).toEqual([]);
  });

  it('reports the file and every user-owned directory above it', () => {
    const problems = binaryTrust(bin);
    expect(problems).toContain(`${bin} is not owned by root`);
    expect(problems).toContain(`${dirname(bin)} is not owned by root`);
    expect(problems).toContain(`${root} is not owned by root`);
    expect(problems.some((p) => p.startsWith('/ '))).toBe(false);
  });

  it('follows a symlink and reports both the link directory and the real one', () => {
    const problems = binaryTrust(join(root, 'bin', 'dumpcap'));
    expect(problems).toContain(`${join(root, 'bin')} is not owned by root`);
    expect(problems.some((p) => p.includes(join('cellar', 'bin', 'dumpcap')))).toBe(true);
  });

  it('reports a group/world-writable root-owned directory', () => {
    // /tmp is root-owned and world-writable on macOS and Linux.
    expect(binaryTrust('/tmp').some((p) => p.endsWith('is group/world-writable'))).toBe(true);
  });

  it('reports a missing binary instead of throwing', () => {
    expect(binaryTrust(join(root, 'nope'))).toEqual([`${join(root, 'nope')} could not be checked (ENOENT)`]);
  });
});

describe('root broker module graph', () => {
  it('loads Node built-ins and project files only, never a third-party package', () => {
    const seen = new Set<string>();
    const external: string[] = [];
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      // Type-only imports are erased and never load at runtime.
      for (const m of src.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]|\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/gm)) {
        const spec = m[1] ?? m[2] ?? m[3];
        if (spec.startsWith('.')) {
          const base = resolve(dirname(file), spec);
          visit([base, `${base}.ts`, join(base, 'index.ts')].find((f) => existsSync(f) && f.endsWith('.ts'))!);
        } else if (!isBuiltin(spec)) {
          external.push(`${file}: ${spec}`);
        }
      }
    };
    visit(resolve(import.meta.dirname, '../server/priv-broker.ts'));
    expect(external).toEqual([]);
    expect([...seen].some((f) => f.endsWith('capture-raw.ts'))).toBe(true);
    expect([...seen].some((f) => f.endsWith('server/capture.ts'))).toBe(false);
  });
});
