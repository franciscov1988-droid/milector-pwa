import { useEffect, useMemo, useRef, useState } from 'react'
import ePub from 'epubjs'
import { loadSettings, saveSettings, uuid, SIZES, LINE_HEIGHTS, MARGINS } from '../lib/settings.js'
import { cleanTitle } from '../lib/cover.js'
import Icon from './Icons.jsx'
import { FONT_FACES } from '../lib/fonts.js'

// Temas de página (fondo / texto), como en los lectores electrónicos.
export const THEMES = {
  light: { label: 'Blanco', bg: '#FFFFFF', fg: '#1B1B1B', dark: false },
  paper: { label: 'Papel', bg: '#F5F3EE', fg: '#2B2A27', dark: false },
  sepia: { label: 'Sepia', bg: '#F6EEDB', fg: '#3D3020', dark: false },
  dark: { label: 'Oscuro', bg: '#1C1C1E', fg: '#D9D6D0', dark: true },
  night: { label: 'Negro', bg: '#000000', fg: '#C9C6C0', dark: true }
}
export const FONTS = {
  literata: { label: 'Literata', stack: '"MLT Literata", "Literata", Georgia, serif' },
  georgia: { label: 'Georgia', stack: 'Georgia, Cambria, "Times New Roman", serif' },
  sans: { label: 'Sans', stack: 'Roboto, "Segoe UI", -apple-system, Helvetica, Arial, sans-serif' },
  original: { label: 'Original', stack: null }
}
const HL_COLORS = [
  { name: 'Amarillo', value: '#FFE066' },
  { name: 'Verde', value: '#A7E0A0' },
  { name: 'Azul', value: '#9BD1F5' },
  { name: 'Rosa', value: '#F3A6C4' }
]
const MARKER_COLOR = '#E11D48' // rojo del señalador (distinto de los subrayados)

// Hoja de estilo que se inserta en cada capítulo del libro.
function buildCss(s) {
  const t = THEMES[s.theme] || THEMES.light
  const fam = FONTS[s.fontFamily]?.stack
  const hyph = s.textAlign === 'justify' ? 'auto' : 'manual'
  return `${FONT_FACES}
html { background: ${t.bg} !important; }
body {
  background: ${t.bg} !important; color: ${t.fg} !important;
  font-size: ${s.fontSize}% !important; line-height: ${s.lineHeight} !important;
  text-align: ${s.textAlign} !important;
  -webkit-hyphens: ${hyph}; hyphens: ${hyph};
  text-rendering: optimizeLegibility; -webkit-font-smoothing: antialiased;
  font-kerning: normal; font-variant-ligatures: common-ligatures;
  ${fam ? `font-family: ${fam} !important;` : ''}
}
p, li, blockquote, dd, dt { line-height: ${s.lineHeight} !important; widows: 2; orphans: 2; }
${fam ? 'p, li, blockquote, dd, dt, div, span, em, i, strong, b, a, h1, h2, h3, h4, h5, h6, small, cite { font-family: inherit !important; }' : ''}
h1, h2, h3, h4, h5, h6 { line-height: 1.3 !important; -webkit-hyphens: manual; hyphens: manual; }
${t.dark ? `body *:not(img):not(svg):not(image) { color: inherit !important; background-color: transparent !important; border-color: #444 !important; }
a, a * { color: #8AB4F8 !important; }` : ''}
::selection { background: rgba(74, 144, 226, .35); }
`
}

function flattenToc(items, depth = 0, out = []) {
  for (const it of items || []) {
    out.push({ label: (it.label || '').trim(), href: it.href, depth })
    if (it.subitems?.length) flattenToc(it.subitems, depth + 1, out)
  }
  return out
}
function stripHash(h) {
  let x = (h || '').split('#')[0]
  try { x = decodeURIComponent(x) } catch {}
  return x.replace(/^(\.\.?\/)+/, '')
}
function sameDoc(a, b) {
  const x = stripHash(a), y = stripHash(b)
  return !!x && !!y && (x === y || x.endsWith('/' + y) || y.endsWith('/' + x))
}

export default function Reader({
  buffer, book, onSaveProgress, onAddBookmark, onRemoveBookmark,
  onSaveHighlight, onRemoveHighlight, onSaveMarker, onRemoveMarker,
  onSync, syncEnabled, remoteProgress, onBack
}) {
  const bookId = book.id
  const progress = book.progress
  const bookmarks = book.bookmarks || []

  const viewerRef = useRef(null)
  const bookRef = useRef(null)
  const rendRef = useRef(null)
  const spineLen = useRef(1)
  const saveTimer = useRef(null)
  const posRef = useRef(null)          // posición mostrada ahora mismo
  const pendingRef = useRef(null)      // posición que falta guardar
  const userNavRef = useRef(0)         // momento del último cambio de página hecho por ti
  const knownUpdatedRef = useRef(progress?.updatedAt || 0)  // última posición conocida (propia o aceptada)
  const dismissedRef = useRef(0)
  const wakeLock = useRef(null)
  const selContents = useRef(null)
  const hlRef = useRef(book.highlights || [])
  const markersRef = useRef(book.markers || [])
  const markModeRef = useRef(false)
  const placeMarkerRef = useRef(() => {})
  const settingsRef = useRef(null)
  const swipeAt = useRef(0)
  const navRef = useRef({ next() {}, prev() {} })

  const [settings, setSettings] = useState(loadSettings)
  settingsRef.current = settings
  const [panel, setPanel] = useState(null)           // 'settings' | 'nav'
  const [navTab, setNavTab] = useState('toc')
  const [pos, setPos] = useState({ percent: progress?.percent || 0, page: 1, total: 1, chapterIndex: 0, progressInChapter: 0, href: '' })
  const [ready, setReady] = useState(false)
  const [toc, setToc] = useState([])
  const [jumpOffer, setJumpOffer] = useState(null)

  const [sel, setSel] = useState(null)
  const [selColor, setSelColor] = useState(HL_COLORS[0].value)
  const [editNote, setEditNote] = useState(null)
  const [activeHL, setActiveHL] = useState(null)
  const [shareBox, setShareBox] = useState(null)
  const [markMode, setMarkMode] = useState(false)   // modo "colocar señalador"
  const [activeMarker, setActiveMarker] = useState(null)
  const [uiVisible, setUiVisible] = useState(true)  // barras visibles (modo inmersivo al ocultarlas)
  const [syncState, setSyncState] = useState('idle') // idle | doing | done
  const toggleUiRef = useRef(() => {})
  toggleUiRef.current = () => setUiVisible((v) => !v)

  const theme = THEMES[settings.theme] || THEMES.light

  async function doSyncNow() {
    flushSave()
    if (!onSync) return
    setSyncState('doing')
    try { await onSync(bookId) } catch {}
    setSyncState('done')
    setTimeout(() => setSyncState('idle'), 1600)
  }

  useEffect(() => { hlRef.current = book.highlights || [] }, [book.highlights])
  useEffect(() => { markersRef.current = book.markers || [] }, [book.markers])
  useEffect(() => { markModeRef.current = markMode }, [markMode])

  // Al abrir, muestra las barras un momento y luego entra en modo inmersivo.
  useEffect(() => {
    const t = setTimeout(() => setUiVisible(false), 1800)
    return () => clearTimeout(t)
  }, [])

  // --- Pasar página (cuenta como "leíste aquí": solo esto guarda la posición) ---
  function goNext() { userNavRef.current = Date.now(); setUiVisible(false); rendRef.current?.next() }
  function goPrev() { userNavRef.current = Date.now(); setUiVisible(false); rendRef.current?.prev() }
  async function goTo(target) {
    userNavRef.current = Date.now()
    try { await rendRef.current?.display(target) } catch {}
  }
  navRef.current = { next: goNext, prev: goPrev }

  function onAnnotationClick(id) { setActiveHL(id) }
  function onMarkerClick(id) { setActiveMarker(id) }

  function applyAllAnnotations() {
    const r = rendRef.current
    if (!r) return
    for (const hl of hlRef.current) {
      try {
        r.annotations.highlight(hl.cfi, { id: hl.id }, () => onAnnotationClick(hl.id), '',
          { fill: hl.color, 'fill-opacity': '0.35' })
      } catch {}
    }
    for (const m of markersRef.current) drawMarker(m)
  }

  function drawMarker(m) {
    const r = rendRef.current
    if (!r) return
    try {
      r.annotations.highlight(m.cfi, { id: m.id, kind: 'marker' }, () => onMarkerClick(m.id), 'mlt-marker',
        { fill: MARKER_COLOR, 'fill-opacity': '0.18', stroke: MARKER_COLOR, 'stroke-width': '1.4', 'stroke-opacity': '0.95' })
    } catch {}
  }

  // Coloca el señalador en la palabra tocada (lo llama el listener del iframe)
  function placeMarker({ cfi, text }) {
    const m = {
      id: uuid(), cfi, text: (text || '').trim().slice(0, 80),
      chapterIndex: pos.chapterIndex, percent: pos.percent, createdAt: Date.now()
    }
    drawMarker(m)
    onSaveMarker(bookId, m)
    setMarkMode(false)
  }
  placeMarkerRef.current = placeMarker

  useEffect(() => {
    let destroyed = false
    const b = ePub(buffer, { openAs: 'binary' })
    bookRef.current = b
    const rendition = b.renderTo(viewerRef.current, {
      width: '100%', height: '100%', flow: 'paginated', manager: 'default', spread: 'auto'
    })
    rendRef.current = rendition
    let lang = 'es'
    b.loaded.metadata.then((m) => { if (m?.language) lang = m.language }).catch(() => {})

    rendition.hooks.content.register((contents) => {
      try {
        const doc = contents.document
        // Estilo de lectura (letra, tamaño, interlineado, tema)
        let st = doc.getElementById('mlt-user-css')
        if (!st) { st = doc.createElement('style'); st.id = 'mlt-user-css'; (doc.head || doc.documentElement).appendChild(st) }
        st.textContent = buildCss(settingsRef.current)
        // Idioma para que la separación silábica funcione en el texto justificado
        const html = doc.documentElement
        if (!html.getAttribute('lang') && !html.getAttribute('xml:lang')) html.setAttribute('lang', lang)

        // Deslizar el dedo para pasar página
        let sx = 0, sy = 0, st0 = 0
        doc.addEventListener('touchstart', (e) => {
          const t = e.changedTouches[0]; sx = t.clientX; sy = t.clientY; st0 = Date.now()
        }, { passive: true })
        doc.addEventListener('touchend', (e) => {
          if (markModeRef.current) return
          const t = e.changedTouches[0]
          const dx = t.clientX - sx, dy = t.clientY - sy
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - st0 < 800) {
            let selText = ''
            try { selText = contents.window.getSelection().toString() } catch {}
            if (selText && selText.trim()) return
            swipeAt.current = Date.now()
            if (dx < 0) navRef.current.next(); else navRef.current.prev()
          }
        }, { passive: true })

        // Toques dentro del texto: colocar señalador (modo señal) o mostrar/ocultar barras.
        doc.addEventListener('click', (e) => {
          if (markModeRef.current) {
            e.preventDefault(); e.stopPropagation()
            const info = wordAtPoint(contents, e.clientX, e.clientY)
            if (info && info.cfi) placeMarkerRef.current(info)
            return
          }
          if (Date.now() - swipeAt.current < 450) return
          if (e.target?.closest?.('a[href]')) return
          let selText = ''
          try { selText = contents.window.getSelection().toString() } catch {}
          if (selText && selText.trim()) return
          toggleUiRef.current()
        }, true)
      } catch {}
    })

    b.ready.then(async () => {
      if (destroyed) return
      spineLen.current = b.spine?.items?.length || 1
      try { const nav = await b.loaded.navigation; setToc(flattenToc(nav?.toc)) } catch {}
      await restore(rendition, b, progress, bookId)
      applyAllAnnotations()
      setReady(true)
      b.locations.generate(1600).then(() => {
        // Recalcula el % con las ubicaciones exactas ya generadas
        const p = posRef.current
        if (p?.cfi && !destroyed) {
          const percent = (b.locations.percentageFromCfi(p.cfi) || 0) * 100
          const np = { ...p, percent }; posRef.current = np; setPos(np)
        }
      }).catch(() => {})
    })

    rendition.on('relocated', (loc) => {
      const chapterIndex = loc.start.index || 0
      const page = loc.start.displayed?.page || 1
      const total = loc.start.displayed?.total || 1
      const progressInChapter = total > 1 ? (page - 1) / (total - 1) : 0
      let percent
      if (b.locations && b.locations.length && b.locations.length()) percent = (b.locations.percentageFromCfi(loc.start.cfi) || 0) * 100
      else percent = ((chapterIndex + progressInChapter) / spineLen.current) * 100
      const p = { cfi: loc.start.cfi, href: loc.start.href, chapterIndex, progressInChapter, percent, page, total }
      posRef.current = p; setPos(p)
      // Solo se guarda cuando TÚ cambias de página. Abrir el libro, girar la pantalla
      // o cambiar la letra no cuenta: así un equipo que solo quedó abierto no pisa la
      // página que leíste en otro.
      if (userNavRef.current && Date.now() - userNavRef.current < 3000) {
        userNavRef.current = 0
        const now = Date.now()
        knownUpdatedRef.current = now
        pendingRef.current = { cfi: p.cfi, chapterIndex, progressInChapter, percent, updatedAt: now }
        scheduleSave()
      }
    })

    rendition.on('selected', (cfiRange, contents) => {
      if (markModeRef.current) return
      let text = ''
      try { text = contents.window.getSelection().toString() } catch {}
      if (!text || !text.trim()) return
      selContents.current = contents
      setSel({ cfiRange, text: text.trim() })
    })

    return () => {
      destroyed = true
      if (saveTimer.current) clearTimeout(saveTimer.current)
      flushSave()
      try { rendition.destroy() } catch {}
      try { b.destroy() } catch {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buffer])

  // Cambios de ajustes: actualiza el estilo del libro y vuelve a la misma página.
  const firstSettings = useRef(true)
  useEffect(() => {
    saveSettings(settings)
    if (firstSettings.current) { firstSettings.current = false; return }
    const r = rendRef.current
    if (!r) return
    const css = buildCss(settings)
    try { for (const c of r.getContents()) { const st = c.document.getElementById('mlt-user-css'); if (st) st.textContent = css } } catch {}
    const cfi = posRef.current?.cfi
    const t = setTimeout(() => {
      try { r.resize() } catch {}
      if (cfi) { try { r.display(cfi) } catch {} }
    }, 120)
    return () => clearTimeout(t)
  }, [settings])

  useEffect(() => {
    const onResize = () => { try { rendRef.current?.resize() } catch {} }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  useEffect(() => {
    async function lock() { try { if ('wakeLock' in navigator) wakeLock.current = await navigator.wakeLock.request('screen') } catch {} }
    lock()
    const onVis = () => { if (document.visibilityState === 'hidden') flushSave(); else lock() }
    const onHide = () => flushSave()
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', onHide)
    window.addEventListener('beforeunload', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('beforeunload', onHide)
      try { wakeLock.current?.release() } catch {}
    }
  }, [])
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') navRef.current.next()
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') navRef.current.prev()
    }
    window.addEventListener('keyup', onKey)
    return () => window.removeEventListener('keyup', onKey)
  }, [])

  // ¿Leíste más reciente en otro dispositivo mientras este estaba abierto? Te ofrece ir allí.
  useEffect(() => {
    const r = remoteProgress
    if (!r || !ready) return
    const ts = r.updatedAt || 0
    if (ts <= Math.max(knownUpdatedRef.current, dismissedRef.current)) return
    const cur = posRef.current
    if (cur && ((r.cfi && r.cfi === cur.cfi) || Math.abs((r.percent || 0) - (cur.percent || 0)) < 0.15)) {
      knownUpdatedRef.current = ts
      return
    }
    setJumpOffer(r)
  }, [remoteProgress, ready])

  async function acceptJump() {
    const r = jumpOffer
    setJumpOffer(null)
    if (!r) return
    knownUpdatedRef.current = r.updatedAt || Date.now()
    pendingRef.current = null
    await restore(rendRef.current, bookRef.current, r, bookId)
  }
  function dismissJump() { dismissedRef.current = jumpOffer?.updatedAt || Date.now(); setJumpOffer(null) }

  function scheduleSave() { if (saveTimer.current) clearTimeout(saveTimer.current); saveTimer.current = setTimeout(() => flushSave(), 600) }
  function flushSave() {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null }
    const p = pendingRef.current
    if (!p) return
    pendingRef.current = null
    onSaveProgress(bookId, p)
  }

  // --- Marcadores de página ---
  const currentBm = useMemo(() => bookmarks.find((bm) =>
    (bm.cfi && bm.cfi === pos.cfi) ||
    (!bm.cfi && bm.chapterIndex === pos.chapterIndex && pos.total > 1 &&
      Math.round((bm.progressInChapter || 0) * (pos.total - 1)) + 1 === pos.page)
  ), [bookmarks, pos])
  function toggleBookmark() {
    if (currentBm) { onRemoveBookmark(bookId, currentBm.id); return }
    const cur = posRef.current || pos
    const chap = chapterLabel(cur.href)
    onAddBookmark(bookId, {
      id: uuid(), bookId, cfi: cur.cfi, chapterIndex: cur.chapterIndex, progressInChapter: cur.progressInChapter,
      percent: cur.percent, snippet: `${chap || `Capítulo ${cur.chapterIndex + 1}`} · ${Math.round(cur.percent)}%`, createdAt: Date.now()
    })
  }
  async function goToBookmark(bm) {
    setPanel(null)
    userNavRef.current = Date.now()
    await restore(rendRef.current, bookRef.current, bm, bookId)
  }

  function chapterLabel(href) {
    if (!href || !toc.length) return ''
    let found = ''
    for (const it of toc) if (sameDoc(it.href, href)) { found = it.label; break }
    return found
  }

  // --- Selección / subrayados ---
  function clearSelection() {
    try { selContents.current?.window.getSelection().removeAllRanges() } catch {}
    setSel(null)
  }
  function createHighlight(color, openNote) {
    if (!sel) return
    const hl = {
      id: uuid(), cfi: sel.cfiRange, text: sel.text, color, note: '',
      chapterIndex: pos.chapterIndex, percent: pos.percent, createdAt: Date.now(), updatedAt: Date.now()
    }
    try {
      rendRef.current.annotations.highlight(hl.cfi, { id: hl.id }, () => onAnnotationClick(hl.id), '',
        { fill: color, 'fill-opacity': '0.35' })
    } catch {}
    onSaveHighlight(bookId, hl)
    clearSelection()
    if (openNote) setEditNote(hl)
  }
  function saveNote(hl, note) { onSaveHighlight(bookId, { ...hl, note, updatedAt: Date.now() }); setEditNote(null) }
  function changeColor(hl, color) {
    try { rendRef.current.annotations.remove(hl.cfi, 'highlight') } catch {}
    try {
      rendRef.current.annotations.highlight(hl.cfi, { id: hl.id }, () => onAnnotationClick(hl.id), '',
        { fill: color, 'fill-opacity': '0.35' })
    } catch {}
    onSaveHighlight(bookId, { ...hl, color, updatedAt: Date.now() })
  }
  function deleteHighlight(hl) {
    try { rendRef.current.annotations.remove(hl.cfi, 'highlight') } catch {}
    onRemoveHighlight(bookId, hl.id)
    setActiveHL(null)
  }
  async function goToHighlight(hl) { setPanel(null); await goTo(hl.cfi) }

  // --- Señaladores ---
  async function goToMarker(m) { setPanel(null); setActiveMarker(null); await goTo(m.cfi) }
  function deleteMarker(m) {
    try { rendRef.current.annotations.remove(m.cfi, 'highlight') } catch {}
    onRemoveMarker(bookId, m.id)
    setActiveMarker(null)
  }

  // --- Compartir con cita ---
  function buildCita(text) {
    const autorTitulo = `${book.author ? book.author + ', ' : ''}${cleanTitle(book.title)}`
    return `"${text.trim()}"\n\n— ${autorTitulo}`
  }
  function doShare(text) {
    const cita = buildCita(text)
    if (navigator.share) { navigator.share({ text: cita }).catch(() => {}); return }
    setShareBox(cita)
  }

  const highlights = book.highlights || []
  const markers = book.markers || []
  const chapter = chapterLabel(pos.href)
  const pagesLeft = pos.total > 1 ? pos.total - pos.page : 0
  const leftText = pagesLeft > 0 ? `${pagesLeft} ${pagesLeft === 1 ? 'página restante' : 'páginas restantes'} en el capítulo` : 'Última página del capítulo'
  const pct = Math.round(pos.percent || 0)

  return (
    <div className={`reader ${theme.dark ? 'is-dark' : ''}`}
      style={{ '--page-bg': theme.bg, '--page-fg': theme.fg, background: theme.bg }}>
      <div className={`rbar ${uiVisible ? '' : 'hidden'}`}>
        <button className="icon" onClick={() => { flushSave(); onBack() }} title="Volver a la biblioteca"><Icon name="back" /></button>
        <h2>{cleanTitle(book.title)}</h2>
        {syncEnabled && (
          <button className="icon" onClick={doSyncNow} title="Sincronizar posición" disabled={syncState === 'doing'}>
            <Icon name={syncState === 'done' ? 'check' : 'sync'} className={syncState === 'doing' ? 'spin' : ''} />
          </button>
        )}
        <button className="icon aa" onClick={() => setPanel('settings')} title="Letra y diseño">Aa</button>
        <button className={`icon ${markMode ? 'active' : ''}`} onClick={() => { setMarkMode((v) => !v); setSel(null); setUiVisible(false) }} title="Señalador (tocar una palabra)"><Icon name="pin" /></button>
        <button className="icon" onClick={() => { setNavTab('toc'); setPanel('nav') }} title="Contenido, marcadores y notas"><Icon name="list" /></button>
        <button className={`icon ${currentBm ? 'on' : ''}`} onClick={toggleBookmark} title={currentBm ? 'Quitar marcador' : 'Marcar esta página'}><Icon name="bookmark" filled={!!currentBm} /></button>
      </div>

      {markMode && (
        <div className="markhint">
          Toca una palabra para dejar tu señal
          <button className="icon" onClick={() => setMarkMode(false)} title="Salir"><Icon name="close" size={18} /></button>
        </div>
      )}

      {jumpOffer && (
        <div className="jump">
          <div className="jt">Leíste hasta el {Math.round(jumpOffer.percent || 0)}% en otro dispositivo.</div>
          <div className="ja">
            <button className="ghost" onClick={dismissJump}>Quedarme aquí</button>
            <button onClick={acceptJump}>Ir allí</button>
          </div>
        </div>
      )}

      <div className="viewer" style={{ '--margin': `${settings.margin}px` }}>
        <div ref={viewerRef} className="viewer-inner" />
        {!ready && (
          <div className="overlay loading" style={{ background: theme.bg }}>
            <span className="spinner" />
          </div>
        )}
        {!sel && !markMode && <div className="nav left" onClick={goPrev} />}
        {!sel && !markMode && <div className="nav right" onClick={goNext} />}
      </div>
      {currentBm && <div className="ribbon" title="Página marcada" />}

      {/* Pie discreto mientras lees (como en los lectores electrónicos) */}
      <div className={`rinfo ${uiVisible ? 'hidden' : ''}`}>
        <span>{ready ? leftText : ''}</span>
        <span>{ready ? `${pct}%` : ''}</span>
      </div>

      {sel && (
        <div className="selbar">
          <div className="swatches">
            {HL_COLORS.map((c) => (
              <button key={c.value} className={`sw ${selColor === c.value ? 'on' : ''}`}
                style={{ background: c.value }} title={c.name} onClick={() => setSelColor(c.value)} />
            ))}
          </div>
          <button className="sb" onClick={() => createHighlight(selColor, false)}><Icon name="pen" size={16} /> Subrayar</button>
          <button className="sb" onClick={() => createHighlight(selColor, true)}><Icon name="note" size={16} /> Nota</button>
          <button className="sb" onClick={() => { doShare(sel.text); clearSelection() }}><Icon name="share" size={16} /> Compartir</button>
          <button className="icon" onClick={clearSelection} title="Cancelar"><Icon name="close" size={18} /></button>
        </div>
      )}

      <div className={`rfoot ${uiVisible ? '' : 'hidden'}`}>
        {chapter && <div className="chap">{chapter}</div>}
        <input type="range" min="0" max="100" step="0.5" value={Math.min(100, pos.percent || 0)}
          onChange={(e) => seekPercent(Number(e.target.value))} />
        <div className="fmeta">
          <span>{pos.total > 1 ? `Página ${pos.page} de ${pos.total} del capítulo` : ''}</span>
          <span>{pct}% leído</span>
        </div>
      </div>

      {panel && <div className="overlay dim" onClick={() => setPanel(null)} />}
      {panel === 'settings' && <SettingsSheet settings={settings} setSettings={setSettings} onClose={() => setPanel(null)} />}
      {panel === 'nav' && (
        <NavPanel tab={navTab} setTab={setNavTab} toc={toc} currentHref={pos.href}
          onGoToc={(it) => { setPanel(null); goTo(it.href) }}
          bookmarks={bookmarks} markers={markers} highlights={highlights}
          onGo={goToBookmark} onRemove={(id) => onRemoveBookmark(bookId, id)}
          onGoMarker={goToMarker} onRemoveMarker={(m) => deleteMarker(m)}
          onGoHL={goToHighlight} onEditHL={(hl) => setEditNote(hl)}
          onShareHL={(t) => doShare(t)} onDeleteHL={deleteHighlight}
          onClose={() => setPanel(null)} />
      )}

      {activeHL && (() => {
        const hl = highlights.find((h) => h.id === activeHL)
        if (!hl) return null
        return (
          <HLActions hl={hl}
            onNote={() => { setActiveHL(null); setEditNote(hl) }}
            onShare={() => { setActiveHL(null); doShare(hl.text) }}
            onColor={(c) => changeColor(hl, c)} onDelete={() => deleteHighlight(hl)} onClose={() => setActiveHL(null)} />
        )
      })()}

      {activeMarker && (() => {
        const m = markers.find((x) => x.id === activeMarker)
        if (!m) return null
        return (
          <div className="modal-bg" onClick={() => setActiveMarker(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <h3>Señal de lectura</h3>
              {m.text ? <p style={{ fontStyle: 'italic' }}>“{m.text}”</p> : null}
              <p style={{ fontSize: 13, color: 'var(--muted)' }}>Capítulo {(m.chapterIndex || 0) + 1} · {Math.round(m.percent || 0)}%</p>
              <button className="btn-full" onClick={() => goToMarker(m)}>Ir a la señal</button>
              <button className="ghost btn-full danger" onClick={() => deleteMarker(m)} style={{ marginTop: 8 }}>Quitar señal</button>
              <button className="ghost btn-full" onClick={() => setActiveMarker(null)} style={{ marginTop: 8 }}>Cerrar</button>
            </div>
          </div>
        )
      })()}

      {editNote && <NoteEditor hl={editNote} onSave={saveNote} onClose={() => setEditNote(null)} />}
      {shareBox && <ShareDialog text={shareBox} onClose={() => setShareBox(null)} />}
    </div>
  )

  async function seekPercent(p) {
    const b = bookRef.current, r = rendRef.current
    if (!r || !b) return
    try {
      if (b.locations?.length?.()) { userNavRef.current = Date.now(); await r.display(b.locations.cfiFromPercentage(p / 100)) }
    } catch {}
  }
}

/* ------------ helpers epub.js ------------ */
// Lleva el libro a una posición guardada. Usa la ubicación exacta (CFI), que no
// depende del tamaño de pantalla ni de la letra; si no la hay (posiciones antiguas o
// de otra copia del archivo), usa capítulo + avance dentro del capítulo.
async function restore(rendition, book, prog, bookId) {
  if (!rendition || !book) return
  try {
    const canCfi = prog?.cfi && !prog.fromOtherCopy && (!prog.bookId || prog.bookId === bookId)
    if (canCfi) {
      try { await rendition.display(prog.cfi); return } catch {}
    }
    let href
    if (prog && typeof prog.chapterIndex === 'number') href = book.spine.get(prog.chapterIndex)?.href
    await rendition.display(href || undefined)
    const frac = prog?.progressInChapter || 0
    if (frac > 0) {
      const total = rendition.currentLocation()?.start?.displayed?.total || 1
      const target = Math.round(frac * (total - 1)) + 1
      let guard = 0
      while ((rendition.currentLocation()?.start?.displayed?.page || 1) < target && guard < total + 3) { await rendition.next(); guard++ }
    }
  } catch { try { await rendition.display() } catch {} }
}

// Palabra bajo el punto tocado → { cfi, text }
function wordAtPoint(contents, x, y) {
  try {
    const doc = contents.document
    let range = null
    if (doc.caretRangeFromPoint) range = doc.caretRangeFromPoint(x, y)
    else if (doc.caretPositionFromPoint) {
      const p = doc.caretPositionFromPoint(x, y)
      if (p) { range = doc.createRange(); range.setStart(p.offsetNode, p.offset); range.collapse(true) }
    }
    if (!range) return null
    const node = range.startContainer
    if (!node || node.nodeType !== 3) return null
    const text = node.nodeValue || ''
    const isWord = (c) => c && /[^\s.,;:!?¡¿"'«»()\[\]{}—–\-]/.test(c)
    let start = range.startOffset, end = range.startOffset
    while (start > 0 && isWord(text[start - 1])) start--
    while (end < text.length && isWord(text[end])) end++
    if (end <= start) return null
    const wr = doc.createRange()
    wr.setStart(node, start); wr.setEnd(node, end)
    let cfi = null
    try { if (contents.cfiFromRange) cfi = contents.cfiFromRange(wr) } catch {}
    if (!cfi) { try { cfi = new ePub.CFI(wr, contents.cfiBase).toString() } catch {} }
    if (!cfi) return null
    return { cfi, text: wr.toString() }
  } catch { return null }
}

/* ------------ paneles y diálogos ------------ */
function SettingsSheet({ settings, setSettings, onClose }) {
  const set = (patch) => setSettings({ ...settings, ...patch })
  const idx = Math.max(0, SIZES.indexOf(settings.fontSize))
  const step = (d) => set({ fontSize: SIZES[Math.min(SIZES.length - 1, Math.max(0, idx + d))] })
  return (
    <div className="sheet" role="dialog" aria-label="Letra y diseño">
      <div className="grab" onClick={onClose} />
      <div className="sz">
        <button className="szb small" onClick={() => step(-1)} disabled={idx === 0} title="Letra más pequeña">A</button>
        <div className="dots">{SIZES.map((s, i) => <span key={s} className={i <= idx ? 'on' : ''} />)}</div>
        <button className="szb big" onClick={() => step(1)} disabled={idx === SIZES.length - 1} title="Letra más grande">A</button>
      </div>

      <div className="sec">Fuente</div>
      <div className="fonts">
        {Object.entries(FONTS).map(([k, f]) => (
          <button key={k} className={`fontopt ${settings.fontFamily === k ? 'on' : ''}`} onClick={() => set({ fontFamily: k })}
            style={f.stack ? { fontFamily: f.stack } : undefined}>
            <span className="fs">Aa</span><span className="fl">{f.label}</span>
          </button>
        ))}
      </div>

      <div className="sec">Tema</div>
      <div className="themes">
        {Object.entries(THEMES).map(([k, t]) => (
          <button key={k} className={`themeopt ${settings.theme === k ? 'on' : ''}`} onClick={() => set({ theme: k })}
            style={{ background: t.bg, color: t.fg }} title={t.label}>
            <span>Aa</span><small>{t.label}</small>
          </button>
        ))}
      </div>

      <div className="two">
        <div>
          <div className="sec">Interlineado</div>
          <Seg items={LINE_HEIGHTS} val={settings.lineHeight} on={(v) => set({ lineHeight: v })} />
        </div>
        <div>
          <div className="sec">Márgenes</div>
          <Seg items={MARGINS} val={settings.margin} on={(v) => set({ margin: v })} />
        </div>
      </div>
      <div className="sec">Alineación</div>
      <Seg items={[{ value: 'justify', label: 'Justificado' }, { value: 'left', label: 'A la izquierda' }]}
        val={settings.textAlign} on={(v) => set({ textAlign: v })} />
      <button className="ghost btn-full" onClick={onClose} style={{ marginTop: 18 }}>Listo</button>
    </div>
  )
}
function Seg({ items, val, on }) {
  return (
    <div className="seg">
      {items.map((it) => (
        <button key={String(it.value)} className={val === it.value ? 'on' : ''} onClick={() => on(it.value)}>{it.label}</button>
      ))}
    </div>
  )
}

function NavPanel({ tab, setTab, toc, currentHref, onGoToc, bookmarks, markers, highlights,
  onGo, onRemove, onGoMarker, onRemoveMarker, onGoHL, onEditHL, onShareHL, onDeleteHL, onClose }) {
  const bms = (bookmarks || []).slice().sort((a, b) => (a.percent || 0) - (b.percent || 0))
  const mks = (markers || []).slice().sort((a, b) => (a.percent || 0) - (b.percent || 0))
  const hls = (highlights || []).slice().sort((a, b) => (a.percent || 0) - (b.percent || 0))
  return (
    <div className="panel">
      <div className="phead">
        <div className="tabs">
          <button className={tab === 'toc' ? 'on' : ''} onClick={() => setTab('toc')}>Contenido</button>
          <button className={tab === 'marks' ? 'on' : ''} onClick={() => setTab('marks')}>Marcadores</button>
          <button className={tab === 'notes' ? 'on' : ''} onClick={() => setTab('notes')}>Notas</button>
        </div>
        <button className="icon" onClick={onClose} title="Cerrar"><Icon name="close" size={20} /></button>
      </div>

      {tab === 'toc' && (
        <div className="toc">
          {toc.length === 0 && <p className="hint">Este libro no trae índice.</p>}
          {toc.map((it, i) => (
            <button key={i} className={`toc-item ${sameDoc(it.href, currentHref) ? 'cur' : ''}`}
              style={{ paddingLeft: 14 + it.depth * 16 }} onClick={() => onGoToc(it)}>{it.label || 'Sin título'}</button>
          ))}
        </div>
      )}

      {tab === 'marks' && (
        <>
          <div className="sub-h">Marcadores de página</div>
          {bms.length === 0 && <p className="hint">Toca el ícono del marcador arriba para marcar una página.</p>}
          {bms.map((bm) => (
            <div className="bm-item" key={bm.id}>
              <div className="txt" onClick={() => onGo(bm)}>{bm.snippet}<div className="sub">{Math.round(bm.percent || 0)}%</div></div>
              <button className="icon" onClick={() => onRemove(bm.id)} title="Eliminar"><Icon name="trash" size={18} /></button>
            </div>
          ))}
          <div className="sub-h" style={{ marginTop: 18 }}>Señaladores</div>
          {mks.length === 0 && <p className="hint">Activa el señalador y toca una palabra para dejar tu señal.</p>}
          {mks.map((m) => (
            <div className="bm-item" key={m.id}>
              <div className="txt" onClick={() => onGoMarker(m)}>
                {m.text ? `“${m.text}”` : 'Señal'}
                <div className="sub">Cap. {(m.chapterIndex || 0) + 1} · {Math.round(m.percent || 0)}%</div>
              </div>
              <button className="icon" onClick={() => onRemoveMarker(m)} title="Quitar"><Icon name="trash" size={18} /></button>
            </div>
          ))}
        </>
      )}

      {tab === 'notes' && (
        <>
          {hls.length === 0 && <p className="hint">Mantén presionado el texto mientras lees para subrayar o anotar.</p>}
          {hls.map((hl) => (
            <div className="hl-item" key={hl.id}>
              <div className="hl-bar" style={{ background: hl.color }} />
              <div className="hl-body">
                <div className="hl-text" onClick={() => onGoHL(hl)}>“{hl.text}”</div>
                {hl.note ? <div className="hl-note">{hl.note}</div> : null}
                <div className="hl-actions">
                  <button className="mini" onClick={() => onEditHL(hl)}>{hl.note ? 'Editar nota' : 'Agregar nota'}</button>
                  <button className="mini" onClick={() => onShareHL(hl.text)}>Compartir</button>
                  <button className="mini danger" onClick={() => onDeleteHL(hl)}>Eliminar</button>
                </div>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
function HLActions({ hl, onNote, onShare, onColor, onDelete, onClose }) {
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Subrayado</h3>
        <p style={{ fontStyle: 'italic' }}>“{hl.text}”</p>
        {hl.note ? <p style={{ fontSize: 14 }}>{hl.note}</p> : null}
        <div className="swatches" style={{ margin: '8px 0 16px' }}>
          {HL_COLORS.map((c) => (
            <button key={c.value} className={`sw ${hl.color === c.value ? 'on' : ''}`} style={{ background: c.value }} title={c.name} onClick={() => onColor(c.value)} />
          ))}
        </div>
        <div className="share-grid">
          <button onClick={onNote}>{hl.note ? 'Editar nota' : 'Nota'}</button>
          <button onClick={onShare}>Compartir</button>
        </div>
        <button className="ghost btn-full danger" onClick={onDelete} style={{ marginTop: 10 }}>Eliminar subrayado</button>
        <button className="ghost btn-full" onClick={onClose} style={{ marginTop: 8 }}>Cerrar</button>
      </div>
    </div>
  )
}
function NoteEditor({ hl, onSave, onClose }) {
  const [text, setText] = useState(hl.note || '')
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Nota</h3>
        <p style={{ fontStyle: 'italic' }}>“{hl.text}”</p>
        <textarea className="ta note" placeholder="Escribe tu nota…" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        <div style={{ height: 12 }} />
        <button className="btn-full" onClick={() => onSave(hl, text)}>Guardar nota</button>
        <button className="ghost btn-full" onClick={onClose} style={{ marginTop: 8 }}>Cancelar</button>
      </div>
    </div>
  )
}
function ShareDialog({ text, onClose }) {
  const enc = encodeURIComponent(text)
  const copy = async () => { try { await navigator.clipboard.writeText(text) } catch {} ; onClose() }
  const open = (url) => { window.open(url, '_blank', 'noopener'); onClose() }
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Compartir cita</h3>
        <p style={{ whiteSpace: 'pre-wrap', fontSize: 14 }}>{text}</p>
        <div className="share-grid">
          <button onClick={copy}>📋 Copiar</button>
          <button onClick={() => open('https://wa.me/?text=' + enc)}>WhatsApp</button>
          <button onClick={() => open('https://twitter.com/intent/tweet?text=' + enc)}>X</button>
          <button onClick={() => open('https://t.me/share/url?url=&text=' + enc)}>Telegram</button>
        </div>
        <button className="ghost btn-full" onClick={onClose} style={{ marginTop: 12 }}>Cerrar</button>
      </div>
    </div>
  )
}
