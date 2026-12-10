import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadChecklists } from '../../../src/server/config/checklists';

function tmpFile(content: string): string {
  const p = join(mkdtempSync(join(tmpdir(), 'rc-')), 'cl.yaml');
  writeFileSync(p, content);
  return p;
}

describe('loadChecklists', () => {
  it('normalises equals string to array', () => {
    const p = tmpFile(`
- id: pre
  title: Pre
  items:
    - { challenge: Gear, response: Down, autoCheck: { control: gear, equals: DOWN } }
    - { challenge: Beacon, response: On, autoCheck: { control: beacon, equals: [ON, AUTO] } }
    - { challenge: Alt, response: ok, autoCheck: { telemetry: altFt, min: 100 } }
    - { challenge: Plain, response: Done }
`);
    const l = loadChecklists(p);
    expect(l[0]!.items[0]!.autoCheck).toEqual({ control: 'gear', equals: ['DOWN'] });
    expect(l[0]!.items[1]!.autoCheck).toEqual({ control: 'beacon', equals: ['ON', 'AUTO'] });
    expect(l[0]!.items[2]!.autoCheck).toEqual({ telemetry: 'altFt', min: 100 });
    expect(l[0]!.items[3]!.autoCheck).toBeUndefined();
  });
  it('rejects autoCheck.telemetry not a Telemetry key', () => {
    const p = tmpFile(`
- id: a
  title: A
  items:
    - { challenge: x, response: y, autoCheck: { telemetry: bogus, min: 1 } }
`);
    expect(() => loadChecklists(p)).toThrow();
  });
});
