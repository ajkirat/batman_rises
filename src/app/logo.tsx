const INK = "#3730a3";
const HALDI = "#f5b81c";

/** The Namma Paisa mark: a chat bubble with a rupee. "ink" is an indigo bubble (for light pages); "haldi" is the inverse, for the indigo header. */
export function Logo({ size = 40, tone = "ink", className }: { size?: number; tone?: "ink" | "haldi"; className?: string }) {
  const bubble = tone === "ink" ? INK : HALDI;
  const mark = tone === "ink" ? HALDI : INK;
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} role="img" aria-label="Namma Paisa" className={className}>
      <rect x="10" y="8" width="100" height="84" rx="30" fill={bubble} />
      <path d="M26 82L24 114L58 90Z" fill={bubble} stroke={bubble} strokeWidth="4" strokeLinejoin="round" />
      <g transform="translate(60 50) scale(.86) translate(-60 -62)" fill="none" stroke={mark} strokeWidth="9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M38 34H82" /><path d="M38 48H82" /><path d="M42 34H56C73 34 73 62 56 62H42" /><path d="M44 62L72 90" />
      </g>
    </svg>
  );
}

/** Logo and name together, for the opening of the app. */
export function Lockup({ size = 56, tone = "ink" }: { size?: number; tone?: "ink" | "haldi" }) {
  return (
    <div className="flex items-center gap-3">
      <Logo size={size} tone={tone} />
      <div className="leading-tight">
        <p className="font-extrabold tracking-tight" style={{ fontSize: size * 0.5, color: tone === "ink" ? INK : "#fdeba8" }}>Namma Paisa</p>
        <p className="font-semibold" style={{ fontSize: size * 0.26, color: tone === "ink" ? "#b7791f" : HALDI }}>ನಮ್ಮ ಪೈಸಾ</p>
      </div>
    </div>
  );
}
