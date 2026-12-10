import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

/** The placeholder shipped in config/local.example.yaml. */
export const EXAMPLE_PASSWORD = 'change-me';
export const MIN_PASSWORD_LENGTH = 8;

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
  // The dashboard is reachable from the internet through the tunnel: refuse a guessable password.
  const pw = r.data.password;
  if (pw === EXAMPLE_PASSWORD) {
    throw new Error(`Refusing to start: the password in ${path} is still the example "${EXAMPLE_PASSWORD}". `
      + `Set your own (at least ${MIN_PASSWORD_LENGTH} characters) in config/local.yaml.`);
  }
  if (pw.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Refusing to start: the password in ${path} must be at least ${MIN_PASSWORD_LENGTH} characters. `
      + `Set a longer one in config/local.yaml.`);
  }
  return r.data;
}
