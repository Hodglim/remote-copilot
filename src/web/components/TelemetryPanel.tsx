import type { Telemetry } from '../../shared/types';

const DASH = '—';
const num = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatAlt(t: Telemetry | null): string {
  return t ? num.format(Math.round(t.altFt)) : DASH;
}
export function formatHdg(t: Telemetry | null): string {
  if (!t) return DASH;
  const h = ((Math.round(t.hdgDeg) % 360) + 360) % 360;
  return String(h).padStart(3, '0');
}
export function formatVs(t: Telemetry | null): string {
  if (!t) return DASH;
  const v = Math.round(t.vsFpm);
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}${num.format(Math.abs(v))}`;
}

export function TelemetryPanel({ telemetry: t }: { telemetry: Telemetry | null }) {
  const rows: [string, string, string][] = [
    ['ALT', formatAlt(t), 'ft'],
    ['HDG', formatHdg(t), '°'],
    ['IAS', t ? num.format(Math.round(t.iasKt)) : DASH, 'kt'],
    ['V/S', formatVs(t), 'fpm'],
    ['GS', t ? num.format(Math.round(t.gsKt)) : DASH, 'kt'],
  ];
  return (
    <section class="area telemetry panel">
      {rows.map(([label, value, unit]) => (
        <div class="tele-row" key={label}>
          <span class="tele-label">{label}</span>
          <span class="tele-value">{value}</span>
          <span class="tele-unit">{t ? unit : ''}</span>
        </div>
      ))}
    </section>
  );
}
