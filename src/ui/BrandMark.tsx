/**
 * LocaCode mark: the bone-white diamond with a punched-out centre dot, drawn as vector so it stays
 * crisp at every size. `tone` picks the diamond colour; the dot is a real hole via a mask.
 */
export default function BrandMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-label="LocaCode"
      focusable="false"
    >
      <defs>
        <mask id="locacode-mark-hole" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
          <rect width="64" height="64" fill="white" />
          <circle cx="32" cy="32" r="7.5" fill="black" />
        </mask>
      </defs>
      <path d="M32 4 L60 32 L32 60 L4 32 Z" fill="currentColor" mask="url(#locacode-mark-hole)" />
    </svg>
  );
}
