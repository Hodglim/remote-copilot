/** PF calls: short requests shown big on every dashboard (e.g. pressed on a tablet next to the PF). */
export const PF_CALLS = [
  { id: 'gear-up', label: 'Gear up' },
  { id: 'gear-down', label: 'Gear down' },
  { id: 'flaps-1', label: 'Flaps 1' },
  { id: 'flaps-2', label: 'Flaps 2' },
  { id: 'flaps-3', label: 'Flaps 3' },
  { id: 'flaps-full', label: 'Flaps full' },
  { id: 'flaps-0', label: 'Flaps 0' },
  { id: 'checklist', label: 'Checklist please' },
  { id: 'standby', label: 'Standby' },
  { id: 'say-again', label: 'Say again' },
  { id: 'atc', label: 'Talk to ATC' },
  { id: 'my-controls', label: 'I have control' },
] as const;
export type PfCallId = typeof PF_CALLS[number]['id'];

export interface PaContext { callsign: string | null; origin: string | null; destination: string | null }

/** Cabin PA and crew-to-cabin announcements. `speech` is what the cockpit speaker reads out. */
export const PA_ANNOUNCEMENTS: { id: string; label: string; chime: 'single' | 'double' | 'triple'; speech: (c: PaContext) => string }[] = [
  { id: 'boarding', label: 'Welcome aboard', chime: 'single',
    speech: c => `Ladies and gentlemen, good day and welcome aboard${c.callsign ? ` flight ${spell(c.callsign)}` : ''}${c.destination ? ` to ${spell(c.destination)}` : ''}. Please take your seats, stow your hand baggage, and fasten your seat belts.` },
  { id: 'doors-arm', label: 'Arm doors', chime: 'double', speech: () => 'Cabin crew, arm doors and cross-check.' },
  { id: 'seats-takeoff', label: 'Seats for take-off', chime: 'double', speech: () => 'Cabin crew, please take your seats for take-off.' },
  { id: 'cruise', label: 'Seat belt sign off', chime: 'single',
    speech: () => 'Ladies and gentlemen, the captain has switched off the seat belt sign. We do recommend you keep your seat belt loosely fastened while seated.' },
  { id: 'turbulence', label: 'Turbulence', chime: 'single',
    speech: () => 'Ladies and gentlemen, we are expecting some turbulence. Please return to your seats and fasten your seat belts.' },
  { id: 'descent', label: 'Starting descent', chime: 'single',
    speech: c => `Ladies and gentlemen, we have started our descent${c.destination ? ` into ${spell(c.destination)}` : ''}. Please return to your seats, fasten your seat belts and bring your seat backs upright.` },
  { id: 'prepare-landing', label: 'Prepare for landing', chime: 'double', speech: () => 'Cabin crew, prepare for landing.' },
  { id: 'seats-landing', label: 'Seats for landing', chime: 'triple', speech: () => 'Cabin crew, seats for landing.' },
  { id: 'doors-disarm', label: 'Disarm doors', chime: 'double', speech: () => 'Cabin crew, disarm doors and cross-check.' },
  { id: 'arrival', label: 'Welcome to destination', chime: 'single',
    speech: c => `Ladies and gentlemen, welcome${c.destination ? ` to ${spell(c.destination)}` : ''}. Please remain seated with your seat belt fastened until the aircraft has come to a complete stop and the seat belt sign has been switched off.` },
];

/** "BAW107" -> "B A W 1 0 7" so speech engines read codes letter by letter. */
function spell(code: string): string {
  return /^[A-Z0-9]{3,8}$/.test(code) ? code.split('').join(' ') : code;
}
