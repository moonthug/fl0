// Each colour for a light theme, then a dark one; the browser picks by the theme's color-scheme.
const PURPLE = "light-dark(#a832f5, #d444ed)"
const BLUE = "light-dark(#4663ef, #6370f5)"
const TEAL = "light-dark(#00bfd0, #00e4d5)"
const LETTERS = "light-dark(#0b1020, #ffffff)"

// The fl0 logo, cropped to its drawing so it lines up with what is beside it.
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="60 82 400 210" role="img" aria-label="fl0" className={className}>
      <defs>
        <linearGradient id="fl0-logo" x1="100" y1="85" x2="205" y2="285" gradientUnits="userSpaceOnUse">
          <stop style={{ stopColor: PURPLE }} />
          <stop offset=".48" style={{ stopColor: BLUE }} />
          <stop offset="1" style={{ stopColor: TEAL }} />
        </linearGradient>
      </defs>

      <g fill="none" stroke="url(#fl0-logo)" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round">
        <Layers />
      </g>

      <g style={{ fill: LETTERS }}>
        <path d="M293 143 Q293 141 296 141 H345 Q348 141 348 144 V155 Q348 158 345 158 H312 V177 H340 Q343 177 343 180 V191 Q343 194 340 194 H312 V227 Q312 230 309 230 H296 Q293 230 293 227Z" />
        <rect x="358" y="141" width="19" height="89" rx="3" />
        <path fillRule="evenodd" d="M424 140 C447 140 459 157 459 185 C459 214 447 232 424 232 C401 232 389 214 389 185 C389 157 401 140 424 140Z M424 157 C414 157 408 167 408 185 C408 204 414 215 424 215 C434 215 440 204 440 185 C440 167 434 157 424 157Z" />
      </g>
    </svg>
  )
}

// The logo's layers on their own, in the text's colour: the icon of a Flow. Hidden from assistive tech, as the Flow's name is beside it.
export function FlowIcon({ size = 20, className }: { size?: number; className?: string }) {
  return (
    // Heavier than in the logo, to match the weight of the Nodes' icons at this size.
    <svg viewBox="57 78 219 219" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <Layers />
    </svg>
  )
}

function Layers() {
  return (
    <>
      <path d="M105 181 L76 197 Q61 206 77 215 L145 252 M178 267 L256 226 Q272 216 257 206 L228 190" />
      <path d="M154 111 L77 146 Q62 154 77 164 L148 198 Q166 207 184 198 L253 162 Q268 153 253 144 L190 112" />
      <path d="M228 190 C248 211 207 218 181 230 Q160 239 159 249" />
      <circle cx="173" cy="106" r="18" />
      <circle cx="159" cy="268" r="18" />
    </>
  )
}
