import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAppConfig } from '../../../src/server/config/appConfig';

function tmpFile(content: string): string {
  const p = join(mkdtempSync(join(tmpdir(), 'rc-')), 'local.yaml');
  writeFileSync(p, content);
  return p;
}

describe('loadAppConfig', () => {
  it('throws when password missing', () => {
    expect(() => loadAppConfig(tmpFile('sessionSecret: abc\n'))).toThrow(/password/);
  });
  it('throws when sessionSecret missing', () => {
    expect(() => loadAppConfig(tmpFile('password: abc\n'))).toThrow(/sessionSecret/);
  });
  it('defaults port to 8080 and simbriefUsername to null', () => {
    const c = loadAppConfig(tmpFile('password: p\nsessionSecret: s\n'));
    expect(c).toEqual({ password: 'p', sessionSecret: 's', simbriefUsername: null, port: 8080 });
  });
  it('reads explicit values', () => {
    const c = loadAppConfig(tmpFile('password: p\nsessionSecret: s\nsimbriefUsername: bob\nport: 9000\n'));
    expect(c.simbriefUsername).toBe('bob');
    expect(c.port).toBe(9000);
  });
});
