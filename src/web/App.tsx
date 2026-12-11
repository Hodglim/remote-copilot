import { useEffect, useState } from 'preact/hooks';
import { MappingPage } from './components/MappingPage';
import { useStore, type Store } from './store';
import { Header } from './components/Header';
import { TelemetryPanel } from './components/TelemetryPanel';
import { MapView } from './components/MapView';
import { ChecklistPanel } from './components/ChecklistPanel';
import { ControlsPanel } from './components/ControlsPanel';
import { CueBar } from './components/CueBar';
import { MonitorStrip } from './components/MonitorStrip';
import { BriefingPanel } from './components/BriefingPanel';
import { CommsPanel } from './components/CommsPanel';
import { cabinAudioDefault, calloutChimeDefault, setCabinAudio, setCalloutChime } from './logic/cabinAudio';

type Tab = 'checklists' | 'briefing' | 'comms';
const TABS: [Tab, string][] = [['checklists', 'Checklists'], ['briefing', 'Briefing'], ['comms', 'Comms']];

function useHash(): string {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const fn = () => setHash(location.hash);
    window.addEventListener('hashchange', fn);
    return () => window.removeEventListener('hashchange', fn);
  }, []);
  return hash;
}

export function App({ store }: { store: Store }) {
  useStore(store);
  const hash = useHash();
  const [tab, setTab] = useState<Tab>('checklists');
  const [cabinAudio, setCabin] = useState(cabinAudioDefault);
  const [calloutChime, setChime] = useState(calloutChimeDefault);
  const { state, online } = store;
  // Single source of truth for "is what we show real?". Reuse in map/controls/checklists.
  const live = online && state?.sim === 'connected';
  if (hash === '#/mapping') return <MappingPage store={store} live={!!live} />;
  return (
    <div class="app">
      {!online ? (
        <div class="banner" role="alert">Connection to Remote Copilot lost — reconnecting…</div>
      ) : state && state.sim === 'disconnected' ? (
        <div class="banner" role="alert">Simulator disconnected.</div>
      ) : null}
      <Header state={state} online={online} />
      <CueBar cues={online && state ? (state.cues ?? []) : null} cabinAudio={cabinAudio} calloutChime={calloutChime} />
      <MonitorStrip state={state} live={!!live} />
      <TelemetryPanel telemetry={live ? (state?.telemetry ?? null) : null} />
      <MapView route={state?.route ?? null} telemetry={live ? (state?.telemetry ?? null) : null} send={store.send} />
      <section class="area checklists panel side-panel">
        <div class="side-tabs" role="tablist">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} class={`side-tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <div class="side-body">
          {tab === 'checklists' && <ChecklistPanel checklists={state?.checklists ?? null} online={online} live={!!live} send={store.send} embedded />}
          {tab === 'briefing' && <BriefingPanel briefing={state?.briefing ?? null} route={state?.route.route ?? null} online={online} send={store.send} />}
          {tab === 'comms' && (
            <CommsPanel radio={state?.radio ?? null} live={!!live} online={online} send={store.send}
              cabinAudio={cabinAudio} onCabinAudio={on => { setCabin(on); setCabinAudio(on); }}
              calloutChime={calloutChime} onCalloutChime={on => { setChime(on); setCalloutChime(on); }} />
          )}
        </div>
      </section>
      <ControlsPanel state={state} live={!!live} send={store.send} lastError={store.lastError} />
    </div>
  );
}
