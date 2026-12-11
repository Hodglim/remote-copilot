import { existsSync } from 'node:fs';
import { loadAppConfig } from './config/appConfig';
import { loadControlMaps } from './config/controlMap';
import { loadChecklists, type ChecklistDef } from './config/checklists';
import { MockSim } from './sim/mockSim';
import { SimConnectSim } from './sim/simconnectSim';
import type { SimSource } from './sim/simSource';
import { readFileSync } from 'node:fs';
import { fetchRoute, parseOfp } from './simbrief/simbrief';
import { AirportLayouts } from './airports/airportLayout';
import { createMappingApi } from './mapping/mappingApi';
import { buildServer } from './server';

const CHECKLISTS_PATH = 'config/checklists/a380.yaml';

async function main(): Promise<void> {
  const mock = process.argv.includes('--mock');

  const config = loadAppConfig();
  const maps = loadControlMaps();
  let checklists: ChecklistDef[] = [];
  if (existsSync(CHECKLISTS_PATH)) checklists = loadChecklists(CHECKLISTS_PATH);
  else console.warn(`${CHECKLISTS_PATH} not found; starting with no checklists.`);

  // Mock mode flies a whole flight (MOCK_PROFILE=cruise for the old level loop); MOCK_RATE=10 runs it 10x faster.
  const rate = Number(process.env.MOCK_RATE ?? '1');
  const mockSim = mock
    ? new MockSim({
      ...(process.env.MOCK_DROP ? { dropWritesMatching: new RegExp(process.env.MOCK_DROP) } : {}),
      profile: process.env.MOCK_PROFILE === 'cruise' ? 'cruise' : 'full',
      rate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    })
    : null;
  const sim: SimSource = mockSim ?? new SimConnectSim();
  const app = await buildServer({
    config, sim, maps, checklists, mapping: createMappingApi(),
    airports: new AirportLayouts({ cacheDir: 'cache/airports' }),
    // SIMBRIEF_FILE=path/to/ofp.json uses a saved OFP instead of SimBrief (offline practice, demos).
    fetchRoute: process.env.SIMBRIEF_FILE
      ? async () => parseOfp(JSON.parse(readFileSync(process.env.SIMBRIEF_FILE!, 'utf8')))
      : (u) => fetchRoute(u),
    onRouteChange: (r) => mockSim?.setRoute(r),
  });

  await app.listen({ host: '127.0.0.1', port: config.port });
  console.log(`Remote Copilot on http://localhost:${config.port}`);

  let stopping = false;
  process.on('SIGINT', () => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      await sim.stop();
      await app.close();
      process.exit(0);
    })();
  });
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
