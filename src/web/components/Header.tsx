import type { AppState } from '../../shared/types';

export function Header({ state, online }: { state: AppState | null; online: boolean }) {
  const route = state?.route.route;
  const sim = !online ? 'lost' : (state?.sim ?? 'disconnected');
  return (
    <header class="area header">
      <h1>REMOTE COPILOT</h1>
      <div class="route">{route ? `${route.origin.ident} → ${route.destination.ident}` : '— → —'}</div>
      <div class={`sim ${sim}`}>
        <span class="dot" />
        {sim === 'connected' ? 'SIM CONNECTED' : sim === 'lost' ? 'LINK LOST' : 'SIM DISCONNECTED'}
      </div>
      <div class="clients">{state && online ? `${state.clients} connected` : ''}</div>
      {!online && <div class="badge offline">OFFLINE</div>}
      <form method="post" action="/logout" class="logout">
        <button type="submit">Logout</button>
      </form>
    </header>
  );
}
