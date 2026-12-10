import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

export interface AppConfig { password: string; sessionSecret: string; simbriefUsername: string | null; port: number }

const schema = z.object({
  password: z.string().min(1),
  sessionSecret: z.string().min(1),
  simbriefUsername: z.string().min(1).nullish().transform(v => v ?? null),
  port: z.number().int().min(1).max(65535).default(8080),
});

export function loadAppConfig(path = 'config/local.yaml'): AppConfig {
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read app config ${path}: ${(e as Error).message}`);
  }
  const r = schema.safeParse(raw ?? {});
  if (!r.success) {
    const msg = r.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`Invalid app config ${path}: ${msg}`);
  }
  return r.data;
}
