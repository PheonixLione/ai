interface LogoIconProps {
  size?: number;
  className?: string;
  /** Show dark squircle background (default true — matches app-icon spec) */
  withBackground?: boolean;
}

export function LogoIcon({ size = 48, className, withBackground = true }: LogoIconProps) {
  const bg = size * (withBackground ? 1 : 0);
  const rx = size * 0.216; // ~224/1024 squircle ratio

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 96 96"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Coach Aira"
    >
      <title>Coach Aira</title>

      {withBackground && (
        <>
          <defs>
            <linearGradient id="bg-grad" x1="0" y1="0" x2="96" y2="96" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#1A1714" />
              <stop offset="100%" stopColor="#0F0D0B" />
            </linearGradient>
          </defs>
          <rect width="96" height="96" rx={rx} fill="url(#bg-grad)" />
        </>
      )}

      {/* Left 3 bars + crossbar — Bone */}
      <line x1="14" y1="62" x2="14" y2="78" stroke="#F2EBDD" strokeWidth="6" strokeLinecap="round" />
      <line x1="26" y1="50" x2="26" y2="78" stroke="#F2EBDD" strokeWidth="6" strokeLinecap="round" />
      <line x1="38" y1="32" x2="38" y2="78" stroke="#F2EBDD" strokeWidth="6" strokeLinecap="round" />
      <line x1="38" y1="56" x2="58" y2="56" stroke="#F2EBDD" strokeWidth="6" strokeLinecap="round" />

      {/* Right 3 bars — Terracotta */}
      <line x1="58" y1="32" x2="58" y2="78" stroke="#C2532A" strokeWidth="6" strokeLinecap="round" />
      <line x1="70" y1="50" x2="70" y2="78" stroke="#C2532A" strokeWidth="6" strokeLinecap="round" />
      <line x1="82" y1="62" x2="82" y2="78" stroke="#C2532A" strokeWidth="6" strokeLinecap="round" />
    </svg>
  );
}
