import { useStore, type Store } from './store';
import { Header } from './components/Header';
import { TelemetryPanel } from './components/TelemetryPanel';
import { MapView } from './components/MapView';
import { ChecklistPanel } from './components/ChecklistPanel';
import { ControlsPanel } from './components/ControlsPanel';

export function App({ store }: { store: Store }) {
  useStore(store);
  const { state, online } = store;
  // Single source of truth for "is what we show real?". Reuse in map/controls/checklists.
  const live = online && state?.sim === 'connected';
  return (
    <div class="app">
      {!online ? (
        <div class="banner" role="alert">Connection to Remote Copilot lost — reconnecting…</div>
      ) : state && state.sim === 'disconnected' ? (
        <div class="banner" role="alert">Simulator disconnected.</div>
      ) : null}
      <Header state={state} online={online} />
      <TelemetryPanel telemetry={live ? (state?.telemetry ?? null) : null} />
      <MapView route={state?.route ?? null} telemetry={live ? (state?.telemetry ?? null) : null} send={store.send} />
      <ChecklistPanel checklists={state?.checklists ?? null} online={online} live={!!live} send={store.send} />
      <ControlsPanel state={state} live={!!live} send={store.send} lastError={store.lastError} />
    </div>
  );
}
