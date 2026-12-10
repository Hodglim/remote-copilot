import { useStore, type Store } from './store';
import { Header } from './components/Header';
import { TelemetryPanel } from './components/TelemetryPanel';
import { MapPlaceholder } from './components/MapPlaceholder';
import { ChecklistsPlaceholder } from './components/ChecklistsPlaceholder';
import { ControlsPlaceholder } from './components/ControlsPlaceholder';

export function App({ store }: { store: Store }) {
  useStore(store);
  const { state, online } = store;
  return (
    <div class="app">
      {state && state.sim === 'disconnected' && (
        <div class="banner" role="alert">Simulator disconnected. Showing last known data.</div>
      )}
      <Header state={state} online={online} />
      <TelemetryPanel telemetry={state?.telemetry ?? null} />
      <MapPlaceholder />
      <ChecklistsPlaceholder />
      <ControlsPlaceholder />
    </div>
  );
}
