/** Boathouse logo: a boat under a gable roof above a wave. Inherits `color`. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true" focusable="false">
      <path d="M17 45 L50 17 L83 45" fill="none" stroke="currentColor" strokeWidth="7.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M21 52 H79 C77.5 60.5 72.5 66 65 67.5 H35 C27.5 66 22.5 60.5 21 52 Z" fill="currentColor" />
      <path d="M15 80.5 q8.75 -6.5 17.5 0 t17.5 0 t17.5 0 t17.5 0" fill="none" stroke="currentColor" strokeWidth="5.5" strokeLinecap="round" />
    </svg>
  );
}
