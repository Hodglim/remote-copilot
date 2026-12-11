import { useState } from 'preact/hooks';
import type { RadioState } from '../../shared/types';
import type { ClientMsg } from '../../shared/protocol';
import { PA_ANNOUNCEMENTS } from '../../shared/calls';

interface Props {
  radio: RadioState | null; live: boolean; online: boolean; send: (m: ClientMsg) => void;
  cabinAudio: boolean; onCabinAudio: (on: boolean) => void;
  calloutChime: boolean; onCalloutChime: (on: boolean) => void;
}

function Entry({ label, placeholder, disabled, onSet }: { label: string; placeholder: string; disabled: boolean; onSet: (v: string) => void }) {
  const [v, setV] = useState('');
  const submit = (e: Event) => { e.preventDefault(); if (v.trim()) { onSet(v.trim()); setV(''); } };
  return (
    <form class="radio-entry" onSubmit={submit}>
      <input type="text" inputMode="decimal" aria-label={label} placeholder={placeholder} value={v} disabled={disabled}
        onInput={e => setV((e.target as HTMLInputElement).value)} />
      <button type="submit" disabled={disabled || !v.trim()}>Set</button>
    </form>
  );
}

/** PM radio work, cabin announcements and this device's sound settings. */
export function CommsPanel({ radio, live, online, send, cabinAudio, onCabinAudio, calloutChime, onCalloutChime }: Props) {
  const canRadio = live && online && !!radio?.available;
  const f = (mhz: number | null) => (live && mhz !== null ? mhz.toFixed(3) : '—');
  return (
    <div class="comms">
      <h3 class="ctl-group-title">
        Radio {radio?.available && !radio.verified && <span class="unverified" title={radio.notes ?? 'Not checked in the cockpit yet'}>unverified</span>}
      </h3>
      {radio?.available ? (
        <div class="radio">
          <div class="radio-row">
            <div class="radio-freq"><span class="radio-label">COM1 ACTIVE</span><span class="radio-val">{f(radio.comActive)}</span></div>
            <button type="button" class="radio-swap" aria-label="Swap active and standby" disabled={!canRadio}
              onClick={() => send({ type: 'radio', action: 'swap' })}>⇄</button>
            <div class="radio-freq"><span class="radio-label">STBY</span><span class="radio-val stby">{f(radio.comStandby)}</span></div>
          </div>
          <Entry label="Standby frequency" placeholder="e.g. 121.800" disabled={!canRadio}
            onSet={v => send({ type: 'radio', action: 'setStandby', value: v })} />
          <div class="radio-row">
            <div class="radio-freq"><span class="radio-label">SQUAWK</span><span class="radio-val">{live ? (radio.squawk ?? '—') : '—'}</span></div>
          </div>
          <Entry label="Squawk" placeholder="e.g. 4721" disabled={!canRadio}
            onSet={v => send({ type: 'radio', action: 'setSquawk', value: v })} />
        </div>
      ) : <p class="brf-hint">No radio mapping for this aircraft.</p>}

      <h3 class="ctl-group-title">Cabin</h3>
      <div class="call-grid">
        {PA_ANNOUNCEMENTS.map(a => (
          <button key={a.id} type="button" class="call-btn pa" disabled={!online} onClick={() => send({ type: 'pa', id: a.id })}>{a.label}</button>
        ))}
      </div>

      <h3 class="ctl-group-title">Sound on this device</h3>
      <label class="cabin-toggle">
        <input type="checkbox" checked={calloutChime} onChange={e => onCalloutChime((e.target as HTMLInputElement).checked)} />
        Chime when a callout appears (for the co-pilot)
      </label>
      <label class="cabin-toggle">
        <input type="checkbox" checked={cabinAudio} onChange={e => onCabinAudio((e.target as HTMLInputElement).checked)} />
        Play cabin announcements (for the PC running the sim)
      </label>
    </div>
  );
}
