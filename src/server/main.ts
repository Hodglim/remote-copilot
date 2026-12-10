import { existsSync } from 'node:fs';
import { loadAppConfig } from './config/appConfig';
import { loadControlMaps } from './config/controlMap';
import { loadChecklists, type ChecklistDef } from './config/checklists';
import { MockSim } from './sim/mockSim';
import { SimConnectSim } from './sim/simconnectSim';
import type { SimSource } from './sim/simSource';
import { fetchRoute } from './simbrief/simbrief';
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

  const mockSim = mock
    ? new MockSim(process.env.MOCK_DROP ? { dropWritesMatching: new RegExp(process.env.MOCK_DROP) } : {})
    : null;
  const sim: SimSource = mockSim ?? new SimConnectSim();
  const app = await buildServer({
    config, sim, maps, checklists, mapping: createMappingApi(),
    fetchRoute: (u) => fetchRoute(u),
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
