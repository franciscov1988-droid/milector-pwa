// Ajustes de lectura (en localStorage).
const KEY = 'milector_reader_settings'

// Pasos de tamaño de letra (como los botones A− / A+ de un lector electrónico).
export const SIZES = [85, 95, 105, 115, 125, 140, 155, 175, 200]
export const LINE_HEIGHTS = [
  { value: 1.35, label: 'Compacto' },
  { value: 1.6, label: 'Normal' },
  { value: 1.9, label: 'Amplio' }
]
export const MARGINS = [
  { value: 14, label: 'Estrecho' },
  { value: 28, label: 'Normal' },
  { value: 52, label: 'Amplio' }
]

// Letra legible y grande por defecto.
export const DEFAULTS = {
  v: 2, theme: 'light', fontSize: 115, fontFamily: 'literata',
  lineHeight: 1.6, textAlign: 'justify', margin: 28
}

function nearest(list, x) {
  return list.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a), list[0])
}

// Pasa los ajustes de la versión anterior al nuevo diseño una sola vez.
function migrate(s) {
  if (s.v === 2) return { ...DEFAULTS, ...s }
  const out = { ...DEFAULTS, ...s, v: 2 }
  const fam = { original: 'literata', serif: 'georgia', mono: 'literata', sans: 'sans' }
  out.fontFamily = fam[s.fontFamily] || 'literata'
  out.fontSize = Math.max(115, nearest(SIZES, Number(s.fontSize) || 115))
  out.lineHeight = nearest(LINE_HEIGHTS.map((x) => x.value), Number(s.lineHeight) || 1.6)
  out.margin = nearest(MARGINS.map((x) => x.value), Number(s.margin) || 28)
  if (!['left', 'justify'].includes(out.textAlign)) out.textAlign = 'justify'
  return out
}

export function loadSettings() {
  let stored = null
  try { stored = JSON.parse(localStorage.getItem(KEY)) } catch {}
  if (!stored) return { ...DEFAULTS }
  return migrate(stored)
}
export function saveSettings(s) { localStorage.setItem(KEY, JSON.stringify(s)) }
export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}
