/** Heights and widths of the books on a shelf, repeated along it. */
const BOOKS = [
  [16, 78], [11, 92], [20, 70], [13, 86], [9, 96], [18, 82], [14, 74], [22, 90], [10, 80], [15, 94], [12, 68], [19, 88]
] as const
const SHELVES = [118, 236, 354]

function Books({ y, from, to, shift }: { y: number; from: number; to: number; shift: number }) {
  const out = []
  let x = from
  for (let i = shift; x < to; i++) {
    const [w, h] = BOOKS[i % BOOKS.length]
    if (x + w > to) break
    // A gap now and then, where a book has been taken down.
    if (i % 9 !== 7) out.push(<rect key={x} className={`scene-book b${(i * 5 + shift) % 6}`} x={x} y={y - h} width={w - 1.5} height={h} rx="1.5" />)
    x += w
  }
  return <>{out}</>
}

/** The library at night: shelves, a window with the moon in it and a reading lamp, in the theme's own colour. */
export function Scene() {
  return (
    <svg className="scene" viewBox="0 0 1200 400" preserveAspectRatio="xMaxYMax slice" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="scene-lamp">
          <stop offset="0" className="scene-glow" stopOpacity="0.55" />
          <stop offset="1" className="scene-glow" stopOpacity="0" />
        </radialGradient>
        <clipPath id="scene-window">
          <path d="M700 330V150a90 90 0 0 1 180 0v180z" />
        </clipPath>
      </defs>
      <rect className="scene-wall" width="1200" height="400" />
      {SHELVES.map((y, i) => (
        <g key={y}>
          <Books y={y} from={330} to={670} shift={i * 4 + 1} />
          <Books y={y} from={912} to={1200} shift={i * 3 + 2} />
          <rect className="scene-shelf" x="320" y={y} width="352" height="7" />
          <rect className="scene-shelf" x="908" y={y} width="292" height="7" />
        </g>
      ))}
      <g clipPath="url(#scene-window)">
        <rect className="scene-sky" x="700" y="60" width="180" height="270" />
        <circle className="scene-moon" cx="826" cy="166" r="27" />
        <circle className="scene-sky" cx="838" cy="158" r="24" />
        {[[732, 118], [752, 176], [846, 222], [770, 92], [728, 226], [862, 120]].map(([cx, cy]) => (
          <circle key={cx} className="scene-moon" cx={cx} cy={cy} r="1.6" />
        ))}
        <path className="scene-hill" d="M700 330v-50q50-34 98-12t82-16v78z" />
      </g>
      <path className="scene-frame" d="M700 330V150a90 90 0 0 1 180 0v180zM790 60v270M700 206h180" />
      <circle cx="1040" cy="262" r="210" fill="url(#scene-lamp)" />
      <path className="scene-desk" d="M880 366h320v34H880z" />
      <path className="scene-desk" d="M1036 300h8v60h-8zM1012 360h56v6h-56z" />
      <path className="scene-shade" d="M1018 252h44l22 50h-88z" />
      <path className="scene-page" d="M934 362q26-14 50 0 24-14 50 0v-8q-26-14-50 0-24-14-50 0z" />
    </svg>
  )
}
