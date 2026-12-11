import { describe, it, expect } from 'vitest';
import { taxiwayLabels, runwayLabels } from '../../src/web/logic/airportDiagram';
import type { AirportLayout } from '../../src/shared/types';

const layout = (taxiways: AirportLayout['taxiways'], runways: AirportLayout['runways'] = []): AirportLayout =>
  ({ icao: 'EGLL', runways, taxiways, aprons: [], stands: [] });

describe('airport diagram labels', () => {
  it('one label per named taxiway section, at its midpoint; unnamed sections get none', () => {
    const l = taxiwayLabels(layout([
      { ref: 'A', line: [[51.0, 0.0], [51.0, 0.01]] },
      { ref: null, line: [[51.1, 0.0], [51.1, 0.01]] },
    ]));
    expect(l).toEqual([{ text: 'A', lat: 51.0, lon: 0.005 }]);
  });

  it('drops a label that would sit within 150 m of another with the same name', () => {
    const l = taxiwayLabels(layout([
      { ref: 'B', line: [[51.0, 0.0], [51.0, 0.002]] },       // midpoint 51.0, 0.001
      { ref: 'B', line: [[51.0, 0.002], [51.0, 0.0032]] },    // midpoint ~70 m east: dropped
      { ref: 'B', line: [[51.0, 0.02], [51.0, 0.022]] },      // ~1.3 km east: kept
      { ref: 'C', line: [[51.0, 0.0], [51.0, 0.002]] },       // different name, same place: kept
    ]));
    expect(l.map(x => x.text)).toEqual(['B', 'B', 'C']);
  });

  it('labels each runway end with its own designator', () => {
    const l = runwayLabels(layout([], [{ ref: '09L/27R', widthM: 50, line: [[51.4775, -0.485], [51.4775, -0.433]] }]));
    expect(l).toEqual([{ text: '09L', lat: 51.4775, lon: -0.485 }, { text: '27R', lat: 51.4775, lon: -0.433 }]);
  });
});
