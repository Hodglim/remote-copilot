import { z } from 'zod';
import type { AppState } from './types';

export type ServerMsg =
  | { type: 'snapshot'; state: AppState }
  | { type: 'update'; partial: Partial<AppState> } // top-level keys replace wholesale
  | { type: 'error'; message: string }
  | { type: 'mappingValues'; values: Record<string, number | null> };

export type ClientMsg =
  | { type: 'setControl'; id: string; value: string }
  | { type: 'tick'; listId: string; index: number; ticked: boolean }
  | { type: 'activateChecklist'; listId: string }
  | { type: 'resetChecklists' }
  | { type: 'reloadRoute' }
  | { type: 'mapWatch'; rpns: string[] }
  | { type: 'mapExec'; rpn: string };

const clientMsgSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('setControl'), id: z.string(), value: z.string() }),
  z.object({ type: z.literal('tick'), listId: z.string(), index: z.number().int(), ticked: z.boolean() }),
  z.object({ type: z.literal('activateChecklist'), listId: z.string() }),
  z.object({ type: z.literal('resetChecklists') }),
  z.object({ type: z.literal('reloadRoute') }),
  z.object({ type: z.literal('mapWatch'), rpns: z.array(z.string()) }),
  z.object({ type: z.literal('mapExec'), rpn: z.string() }),
]);

/** Returns null on bad JSON, unknown type, or wrong field types. */
export function parseClientMsg(raw: string): ClientMsg | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = clientMsgSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export function applyServerMsg(state: AppState | null, msg: ServerMsg): AppState | null {
  switch (msg.type) {
    case 'snapshot':
      return msg.state;
    case 'update':
      return state ? { ...state, ...msg.partial } : null;
    default:
      return state;
  }
}
