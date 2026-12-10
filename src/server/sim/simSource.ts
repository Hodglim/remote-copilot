import type { EventEmitter } from 'node:events';
import type { SimStatus, Telemetry } from '../../shared/types';

export interface SimEvents {
  status: [SimStatus];
  telemetry: [Telemetry];
  aircraft: [string | null];
  value: [rpn: string, value: number];
  /**
   * These rpns' last emitted values can no longer be trusted (e.g. the MobiFlight sync fence was lost):
   * consumers must treat them as unknown until the next 'value' for the rpn. Only SimConnectSim emits it;
   * MockSim's reads are synchronous and never go stale. A 'disconnected' status implies it for everything.
   */
  unknown: [rpns: string[]];
}

export interface SimSource extends EventEmitter<SimEvents> {
  start(): void;
  stop(): Promise<void>;
  /** Replaces this owner's watch set; the source watches the union. Emits 'value' on change and once on first read. */
  watch(owner: string, rpns: string[]): void;
  /** Runs RPN code in the sim. Rejects if disconnected. */
  execute(rpn: string): Promise<void>;
}
