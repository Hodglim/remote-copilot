import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Store } from '../store';

interface Candidates { [id: string]: { reads: string[]; writes: string[]; notes?: string } }
interface PosRow { value: string; label: string; raw: string; set: string }
interface EntryPosition { value: string; label: string; raw?: number | [number, number]; set?: string }
/** GET /api/mapping/control/:id */
interface EntryResponse { mapFile: string; control: { id: string; read?: string; positions: EntryPosition[]; verified: boolean; notes?: string } }

const emptyRow = (): PosRow => ({ value: '', label: '', raw: '', set: '' });
const toRow = (p: EntryPosition): PosRow => ({
  value: p.value, label: p.label,
  raw: p.raw === undefined ? '' : Array.isArray(p.raw) ? `${p.raw[0]},${p.raw[1]}` : String(p.raw),
  set: p.set ?? '',
});

function parseRaw(s: string): number | [number, number] | undefined | 'bad' {
  const t = s.trim();
  if (t === '') return undefined;
  const nums = t.split(',').map((x) => Number(x.trim()));
  if (nums.some((n) => Number.isNaN(n))) return 'bad';
  if (nums.length === 1) return nums[0]!;
  if (nums.length === 2) return [nums[0]!, nums[1]!];
  return 'bad';
}

/** Hidden `#/mapping` page: try candidate RPN reads/writes against the live sim and save working ones to the YAML map. */
export function MappingPage({ store, live }: { store: Store; live: boolean }) {
  const defs = store.state?.controls.defs ?? [];
  const mapId = store.state?.aircraft.mapId ?? null;
  const [cands, setCands] = useState<Candidates>({});
  const [controlId, setControlId] = useState('');
  const [extraReads, setExtraReads] = useState<string[]>([]);
  const [extraWrites, setExtraWrites] = useState<string[]>([]);
  const [rpnText, setRpnText] = useState('');
  const [read, setRead] = useState('');
  const [rows, setRows] = useState<PosRow[]>([emptyRow()]);
  const [notes, setNotes] = useState('');
  const [mapFile, setMapFile] = useState(`${mapId ?? 'inibuilds-a380'}.yaml`);
  /** Set once the user edits the map file or an entry supplies it: then the snapshot's mapId no longer overrides it. */
  const mapFileFixed = useRef(false);
  /** The form holds the full current entry (or a confirmed-new one) only once this is true; save is blocked before. */
  const [loaded, setLoaded] = useState(false);
  const selected = useRef('');
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (mapId && !mapFileFixed.current) setMapFile(`${mapId}.yaml`);
  }, [mapId]);

  useEffect(() => {
    fetch('/api/mapping/candidates')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((c: Candidates) => setCands(c))
      .catch((e: Error) => setStatus({ ok: false, text: `Could not load candidates: ${e.message}` }));
  }, []);

  const ids = useMemo(() => [...new Set([...defs.map((d) => d.id), ...Object.keys(cands)])].sort(), [defs, cands]);
  const cand = cands[controlId];
  const reads = [...new Set([...(cand?.reads ?? []), ...extraReads, ...(read ? [read] : [])])];
  const writes = [...new Set([...(cand?.writes ?? []), ...extraWrites])];
  const watchKey = reads.join('|');

  useEffect(() => {
    if (store.online) store.send({ type: 'mapWatch', rpns: reads });
    return () => { if (store.online) store.send({ type: 'mapWatch', rpns: [] }); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchKey, store.online]);

  const fire = (rpn: string) => { if (live) store.send({ type: 'mapExec', rpn }); };
  const valueText = (rpn: string) => {
    const v = store.mappingValues[rpn];
    return v === undefined || v === null ? 'unknown' : String(v);
  };
  const addRpn = (kind: 'read' | 'write') => {
    const t = rpnText.trim();
    if (!t) return;
    if (kind === 'read') setExtraReads((r) => [...r, t]); else setExtraWrites((w) => [...w, t]);
    setRpnText('');
  };
  const setRow = (i: number, patch: Partial<PosRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  function selectControl(id: string) {
    selected.current = id;
    setControlId(id);
    setExtraReads([]);
    setExtraWrites([]);
    setRead('');
    setRows([emptyRow()]);
    setNotes(cands[id]?.notes ?? '');
    setStatus(null);
    setLoaded(false);
    if (!id) return;
    // Prefill from the saved entry so a save never silently drops fields the form didn't show.
    fetch(`/api/mapping/control/${encodeURIComponent(id)}`)
      .then(async (r) => {
        if (selected.current !== id) return;
        if (r.status === 404) { setLoaded(true); return; } // new control: empty form is the whole truth
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const e = (await r.json()) as EntryResponse;
        if (selected.current !== id) return;
        setRead(e.control.read ?? '');
        setRows(e.control.positions.length ? e.control.positions.map(toRow) : [emptyRow()]);
        setNotes(e.control.notes ?? '');
        setMapFile(e.mapFile);
        mapFileFixed.current = true;
        setLoaded(true);
      })
      .catch((err: Error) => {
        if (selected.current === id) setStatus({ ok: false, text: `Could not load the saved entry for ${id}: ${err.message} (save disabled)` });
      });
  }

  async function save(verified: boolean) {
    if (!controlId) { setStatus({ ok: false, text: 'Choose a control first' }); return; }
    if (!loaded) { setStatus({ ok: false, text: 'The saved entry has not loaded yet; not saving' }); return; }
    const positions = [];
    for (const r of rows) {
      if (!r.value && !r.label && !r.raw && !r.set) continue;
      const raw = parseRaw(r.raw);
      if (raw === 'bad') { setStatus({ ok: false, text: `Bad raw "${r.raw}" (use a number or "min,max")` }); return; }
      positions.push({ value: r.value, label: r.label || r.value, ...(raw !== undefined ? { raw } : {}), ...(r.set ? { set: r.set } : {}) });
    }
    // The form mirrors the whole entry, so an empty read/notes means "remove it" (explicit null).
    const control = { id: controlId, read: read || null, positions, verified, notes: notes || null };
    try {
      const res = await fetch('/api/mapping/save', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mapFile, control }),
      });
      const body = (await res.json()) as { ok: boolean; error?: string };
      setStatus(res.ok && body.ok
        ? { ok: true, text: `Saved ${controlId} (${verified ? 'verified' : 'unverified'}) to ${mapFile}` }
        : { ok: false, text: body.error ?? `HTTP ${res.status}` });
    } catch (e) {
      setStatus({ ok: false, text: `Save failed: ${(e as Error).message}` });
    }
  }

  return (
    <div class="mapping">
      <h1>Mapping test</h1>
      <p class="map-warning" role="alert">Writes go straight to the sim.</p>
      <p class="map-meta">
        Sim: {store.state?.sim ?? 'unknown'} · Aircraft: {store.state?.aircraft.title ?? 'unknown'} ·{' '}
        {live ? 'live' : 'not live — writes disabled'} · <a href="#/">Back to dashboard</a>
      </p>

      <div class="map-row">
        <label>Control{' '}
          <select value={controlId} onChange={(e) => selectControl((e.target as HTMLSelectElement).value)}>
            <option value="">— choose —</option>
            {controlId && !ids.includes(controlId) && <option value={controlId}>{controlId} (new)</option>}
            {ids.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        <input type="text" placeholder="or type a new control id, press Enter" onKeyDown={(e) => {
          const el = e.target as HTMLInputElement;
          if (e.key === 'Enter' && el.value.trim()) { selectControl(el.value.trim()); el.value = ''; }
        }} />
      </div>

      <section class="panel">
        <h2>Reads</h2>
        {reads.length === 0 && <p class="dim">No candidate reads. Add one below.</p>}
        {reads.map((r) => (
          <div class="map-row" key={r}>
            <code>{r}</code> <b class="map-val">{valueText(r)}</b>
            <button type="button" onClick={() => setRead(r)} disabled={read === r}>{read === r ? 'Chosen read' : 'Use as read'}</button>
          </div>
        ))}
        <p>Chosen read: <code>{read || '(none)'}</code>{' '}
          {read && <button type="button" onClick={() => setRead('')}>Clear read</button>}
        </p>
      </section>

      <section class="panel">
        <h2>Writes</h2>
        {writes.length === 0 && <p class="dim">No candidate writes. Add one below.</p>}
        {writes.map((w) => (
          <div class="map-row" key={w}>
            <code>{w}</code>
            <button type="button" class="fire" disabled={!live} onClick={() => fire(w)}>Fire</button>
          </div>
        ))}
      </section>

      <section class="panel">
        <h2>Try an RPN</h2>
        <input class="map-rpn" type="text" value={rpnText} placeholder="(L:SOME_VAR) or 1 (>L:SOME_VAR)" onInput={(e) => setRpnText((e.target as HTMLInputElement).value)} />
        {' '}
        <button type="button" onClick={() => addRpn('read')}>Add as read</button>{' '}
        <button type="button" onClick={() => addRpn('write')}>Add as write</button>{' '}
        <button type="button" class="fire" disabled={!live || !rpnText.trim()} onClick={() => fire(rpnText.trim())}>Fire now</button>
      </section>

      <section class="panel">
        <h2>Positions</h2>
        {rows.map((r, i) => (
          <div class="map-row" key={i}>
            <input type="text" placeholder="value" value={r.value} onInput={(e) => setRow(i, { value: (e.target as HTMLInputElement).value })} />
            <input type="text" placeholder="label" value={r.label} onInput={(e) => setRow(i, { label: (e.target as HTMLInputElement).value })} />
            <input type="text" placeholder="raw (n or min,max)" value={r.raw} onInput={(e) => setRow(i, { raw: (e.target as HTMLInputElement).value })} />
            <button type="button" disabled={!read || store.mappingValues[read] == null} onClick={() => setRow(i, { raw: String(store.mappingValues[read]) })}>Use current raw</button>
            <input type="text" placeholder="set (RPN)" value={r.set} list="map-writes" onInput={(e) => setRow(i, { set: (e.target as HTMLInputElement).value })} />
            <button type="button" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <datalist id="map-writes">{writes.map((w) => <option key={w} value={w} />)}</datalist>
        <button type="button" onClick={() => setRows((rs) => [...rs, emptyRow()])}>Add position</button>
      </section>

      <section class="panel">
        <h2>Save</h2>
        <div class="map-row">
          <label>Map file <input type="text" value={mapFile} onInput={(e) => { mapFileFixed.current = true; setMapFile((e.target as HTMLInputElement).value); }} /></label>
          <label>Notes <input class="map-rpn" type="text" value={notes} onInput={(e) => setNotes((e.target as HTMLInputElement).value)} /></label>
        </div>
        <button type="button" onClick={() => void save(true)}>Save verified</button>{' '}
        <button type="button" onClick={() => void save(false)}>Save unverified</button>
        {status && <p class={status.ok ? 'map-ok' : 'map-bad'} role="status">{status.text}</p>}
      </section>
    </div>
  );
}
