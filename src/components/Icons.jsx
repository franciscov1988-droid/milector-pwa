// Íconos de línea sencillos (estilo limpio, como los de un lector electrónico).
const P = {
  back: 'M15 18l-6-6 6-6',
  bookmark: 'M6 3h12v18l-6-4.5L6 21z',
  list: 'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01',
  pin: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 1 1 13 0c0 5.4-6.5 11-6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  sync: 'M20 11a8 8 0 0 0-14.3-4.9M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9M20 20v-4h-4',
  close: 'M6 6l12 12M18 6L6 18',
  more: 'M12 5h.01M12 12h.01M12 19h.01',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  cloud: 'M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6.2 9 4.5 4.5 0 0 0 7 18z',
  check: 'M5 12.5l4.5 4.5L19 7',
  pen: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  share: 'M12 4v11M8 8l4-4 4 4M5 13v6h14v-6',
  note: 'M5 4h10l4 4v12H5zM14 4v5h5M8 13h8M8 17h5',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5h.01',
  menu: 'M4 7h16M4 12h16M4 17h16'
}

export default function Icon({ name, size = 22, filled = false, stroke = 1.8, className = '' }) {
  const d = P[name]
  if (!d) return null
  return (
    <svg className={`ic ${className}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  )
}
