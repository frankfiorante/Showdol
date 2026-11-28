/** The thin yellow bolt that divides your side (above) from the AI's (below). */
export function Bolt({top, bottom = 'transparent'}: {top: string; bottom?: string}) {
  return (
    <svg className="bolt" viewBox="0 0 358 40" preserveAspectRatio="none" style={{background: bottom}} aria-hidden focusable="false">
      <path d="M0 0H358V9L171 27L163 13L0 29Z" fill={top} />
      <path d="M-4 29.4L163 13L171 27L362 8.6" fill="none" stroke="var(--go)" strokeWidth="3.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
