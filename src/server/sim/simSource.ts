import type { EventEmitter } from 'node:events';
import type { SimStatus, Telemetry } from '../../shared/types';

export interface SimEvents {
  status: [SimStatus];
  telemetry: [Telemetry];
  aircraft: [string | null];
  value: [rpn: string, value: number];
}

export interface SimSource extends EventEmitter<SimEvents> {
  start(): void;
  stop(): Promise<void>;
  /** Replaces this owner's watch set; the source watches the union. Emits 'value' on change and once on first read. */
  watch(owner: string, rpns: string[]): void;
  /** Runs RPN code in the sim. Rejects if disconnected. */
  execute(rpn: string): Promise<void>;
}
