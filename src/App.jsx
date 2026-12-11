import { useEffect, useMemo, useRef, useState } from 'react'
import * as DB from './lib/db.js'
import * as FB from './lib/firebase.js'
import * as CLOUD from './lib/cloud.js'
import { importEpubFile } from './lib/epubImport.js'
import { downloadBackup, importBackupFile } from './lib/backup.js'
import { makeThumbDataUrl, dataUrlToBlob } from './lib/coverUtil.js'
import Library from './components/Library.jsx'
import Reader from './components/Reader.jsx'
import Icon from './components/Icons.jsx'

const hiddenInput = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', border: 0, opacity: 0 }

function activity(b) { return Math.max(b.lastOpenedAt || 0, b.progress?.updatedAt || 0) }

export default function App() {
  const [localBooks, setLocalBooks] = useState([])
  const [cloudMeta, setCloudMeta] = useState({})   // id -> remote
  const [current, setCurrent] = useState(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [toast, setToast] = useState('')
  const [menu, setMenu] = useState(false)
  const [backupModal, setBackupModal] = useState(false)
  const [delAsk, setDelAsk] = useState(null)        // libro que se va a eliminar

  // Firebase / sesión
  const [user, setUser] = useState(null)
  const [configModal, setConfigModal] = useState(false)
  const [authModal, setAuthModal] = useState(false)
  const [cfgText, setCfgText] = useState('')
  const [email, setEmail] = useState('')
  const [pass, setPass] = useState('')

  const fileInput = useRef(null)
  const importInput = useRef(null)
  const coverInput = useRef(null)
  const pendingCoverBook = useRef(null)
  const installEvt = useRef(null)
  const unsubLib = useRef(null)
  const firstSnap = useRef(true)
  const [canInstall, setCanInstall] = useState(false)
  const [coverVer, setCoverVer] = useState(0)   // fuerza refrescar portadas

  async function reload() { setLocalBooks(await DB.getAllBooks()) }
  useEffect(() => { reload() }, [])

  // Lista mostrada: une libros locales + los que solo están en la nube.
  // El progreso mostrado es el MÁS AVANZADO entre lo local y lo de la nube,
  // para que el % aparezca al instante aunque no hayas reabierto el libro.
  const books = useMemo(() => {
    const byId = new Map()
    const localKeys = new Set()
    for (const b of localBooks) {
      const r = cloudMeta[b.id]
      const k = CLOUD.titleKey(b); if (k) localKeys.add(k)
      byId.set(b.id, { ...b, cloudOnly: false, progress: CLOUD.newerProgress(b.progress, CLOUD.bestRemoteFor(b, cloudMeta)), coverThumb: r?.coverThumb || null })
    }
    for (const id of Object.keys(cloudMeta)) {
      if (!byId.has(id)) {
        const r = cloudMeta[id]
        // Libro eliminado (en este u otro equipo): no se muestra.
        if (r.deleted || CLOUD.isPendingDeleted(r)) continue
        // Otra copia de un libro que ya tienes aquí: no se muestra repetido.
        const k = CLOUD.titleKey(r); if (k && localKeys.has(k)) continue
        byId.set(id, { id, title: r.title || 'Libro', author: r.author || '', progress: CLOUD.remoteProgressOf(r), bookmarks: r.bookmarks || [], lastOpenedAt: 0, cloudOnly: true, coverThumb: r.coverThumb || null })
      }
    }
    return [...byId.values()].sort((a, b) => {
      const d = activity(b) - activity(a)
      return d !== 0 ? d : (a.title || '').localeCompare(b.title || '')
    })
  }, [localBooks, cloudMeta])

  // --- Firebase: observar sesión ---
  useEffect(() => {
    if (!FB.hasConfig()) return
    FB.initFirebase()
    const unsub = FB.watchAuth((u) => {
      setUser(u || null)
      if (u && FB.isCloudOn()) startLibraryListener(u.uid)
      else stopLibraryListener()
    })
    return () => { unsub && unsub(); stopLibraryListener() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function stopLibraryListener() {
    if (unsubLib.current) { unsubLib.current(); unsubLib.current = null }
    firstSnap.current = true
  }
  function startLibraryListener(uid) {
    stopLibraryListener()
    unsubLib.current = FB.watchLibrary(uid, async (items) => {
      // Aplica progreso remoto al local y refresca
      const map = {}
      for (const r of items) map[r.id] = r
      await applyCloud(map, uid)
      setCloudMeta(map)
      await reload()
      if (CLOUD.pendingDeletes().length) CLOUD.flushPendingDeletes(uid, map)
      // Primera vez: sube los libros locales que falten en la nube
      if (firstSnap.current) {
        firstSnap.current = false
        const ids = new Set(items.map((x) => x.id))
        try { await CLOUD.uploadMissing(uid, ids, (i, t, n) => setStatus(`Respaldando ${i}/${t}…`)) } catch {}
        setStatus('')
      }
    })
  }

  // Aplica a los libros de este equipo la posición más reciente de la nube
  // (de su propio documento o de otra copia del mismo libro).
  async function applyCloud(map, uid) {
    // Primero los borrados hechos en otros equipos.
    try {
      const { removed } = await CLOUD.applyDeletions(uid, map)
      if (removed.length) onRemovedElsewhere(removed)
    } catch {}
    for (const r of Object.values(map)) { try { await CLOUD.applyRemoteBook(r) } catch {} }
    try {
      for (const b of await DB.getAllBooks()) {
        const best = CLOUD.bestRemoteFor(b, map)
        if (best && CLOUD.newerProgress(b.progress, best) === best && best !== b.progress) {
          b.progress = best
          await DB.putBook(b)
        }
      }
    } catch {}
  }

  // Si el libro abierto se eliminó desde otro equipo, se cierra el lector.
  const currentRef = useRef(null)
  currentRef.current = current
  function onRemovedElsewhere(removed) {
    const open = currentRef.current?.book
    if (open && removed.some((b) => b.id === open.id)) {
      setCurrent(null)
      showToast(`“${open.title}” se eliminó desde otro equipo`)
    } else if (removed.length === 1) {
      showToast(`“${removed[0].title}” se eliminó desde otro equipo`)
    } else {
      showToast(`${removed.length} libros se eliminaron desde otro equipo`)
    }
  }

  // Al volver a la app (por ejemplo, del teléfono en segundo plano), pide a la nube
  // la última posición en vez de esperar a que la conexión en vivo se reponga.
  const userRef = useRef(null)
  userRef.current = user
  useEffect(() => {
    let last = 0
    async function refresh() {
      const u = userRef.current
      if (!u || !FB.isCloudOn() || Date.now() - last < 4000) return
      last = Date.now()
      try {
        const remotes = await FB.cloudGetAllBooks(u.uid, 8000)
        const map = {}; for (const x of remotes) map[x.id] = x
        await applyCloud(map, u.uid)
        setCloudMeta(map)
        await reload()
        if (CLOUD.pendingDeletes().length) CLOUD.flushPendingDeletes(u.uid, map)
      } catch { /* sin conexión */ }
    }
    const onVis = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('online', refresh)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('online', refresh) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onBip = (e) => { e.preventDefault(); installEvt.current = e; setCanInstall(true) }
    window.addEventListener('beforeinstallprompt', onBip)
    return () => window.removeEventListener('beforeinstallprompt', onBip)
  }, [])

  function showToast(msg) { setToast(msg); setTimeout(() => setToast(''), 2800) }

  // --- Activar sincronización ---
  function enableSync() {
    setMenu(false)
    if (!FB.hasConfig()) { setCfgText(''); setConfigModal(true); return }
    setAuthModal(true)
  }
  function saveConfig() {
    try {
      const cfg = FB.parseConfig(cfgText)
      FB.saveConfig(cfg)
      FB.initFirebase()
      setConfigModal(false)
      setAuthModal(true)
    } catch (e) { showToast(e.message) }
  }
  async function doAuth(create) {
    if (!email.trim() || !pass) { showToast('Escribe tu correo y contraseña'); return }
    setBusy(true); setStatus(create ? 'Creando cuenta…' : 'Entrando…')
    try {
      const u = create ? await FB.signUp(email.trim(), pass) : await FB.signInEmail(email.trim(), pass)
      FB.setCloudOn(true)
      setUser(u); setAuthModal(false); setPass('')
      startLibraryListener(u.uid)
      showToast('Sincronización activada')
    } catch (e) {
      showToast(traducirError(e.message))
    } finally { setBusy(false); setStatus('') }
  }
  async function disableSync() {
    setMenu(false)
    stopLibraryListener()
    FB.setCloudOn(false)
    await FB.logout()
    setUser(null); setCloudMeta({})
    showToast('Sincronización desactivada (la lectura sigue funcionando)')
  }

  // Sincronización MANUAL completa: sube lo local y baja la última posición de
  // todos los libros (el botón "Sincronizar").
  async function syncNow() {
    if (!user || !FB.isCloudOn()) { setMenu(false); enableSync(); return }
    setMenu(false); setBusy(true); setStatus('Sincronizando…')
    try {
      const r = await CLOUD.syncAll(user.uid, (fase, i, t) => setStatus(`${fase} ${i}/${t}…`))
      const map = {}; for (const x of r.remotes) map[x.id] = x
      if (r.removed?.length) onRemovedElsewhere(r.removed)
      await applyCloud(map, user.uid)
      setCloudMeta(map)
      await reload()
      showToast(r.pulled > 0 ? `Sincronizado · ${r.pulled} libro(s) actualizado(s)` : 'Sincronizado · todo al día')
    } catch (e) { showToast('Error al sincronizar: ' + e.message) }
    finally { setBusy(false); setStatus('') }
  }

  // Fuerza la subida de la posición del libro que se acaba de leer.
  async function syncBookNow(bookId) {
    if (!user || !FB.isCloudOn()) return
    try { const b = await DB.getBook(bookId); if (b) await CLOUD.uploadBook(user.uid, b) } catch {}
  }

  // --- Importar ---
  async function onPickEpubs(ev) {
    const files = [...(ev.target.files || [])]
    ev.target.value = ''
    if (!files.length) return
    setBusy(true)
    try {
      let n = 0; const added = []
      for (const f of files) { setStatus(`Importando ${++n}/${files.length}…`); added.push(await importEpubFile(f)) }
      // Volver a agregar un libro eliminado lo recupera (también en la nube).
      for (const bk of added) if (bk) CLOUD.dropPendingFor(bk)
      await reload()
      showToast(files.length > 1 ? `${files.length} libros agregados` : 'Libro agregado')
      if (user && FB.isCloudOn()) {
        setStatus('Respaldando en la nube…')
        for (const bk of added) if (bk) { try { await CLOUD.uploadBook(user.uid, bk, { revive: !!cloudMeta[bk.id]?.deleted }) } catch {} }
      }
    } catch (e) { showToast('Error al importar: ' + e.message) }
    finally { setBusy(false); setStatus('') }
  }

  // --- Abrir libro (trae la última página de la nube) ---
  async function openBook(book) {
    // Libro que está en tu nube pero sin el archivo en este dispositivo
    if (book.cloudOnly || !(await DB.getEpub(book.id))) {
      showToast('Este libro está en tu nube. Agrégalo aquí con “＋ Agregar EPUB” (el mismo archivo); tu última página ya está guardada.')
      return
    }
    setBusy(true); setStatus('Abriendo…')
    try {
      // Traer el progreso más reciente desde Firestore (la última página de otro equipo)
      if (user && FB.isCloudOn()) {
        setStatus('Buscando tu última página…')
        let remote = null
        try { remote = await FB.cloudGetBook(user.uid, book.id) } catch { /* sin conexión: usamos lo local */ }
        try {
          const local = await DB.getBook(book.id)
          const best = local && CLOUD.bestRemoteFor(local, cloudMeta, remote)
          if (best && CLOUD.newerProgress(local.progress, best) === best && best !== local.progress) {
            local.progress = best
            await DB.putBook(local)
          }
        } catch {}
      }
      const fresh = await DB.getBook(book.id)
      const ab = await DB.getEpub(book.id)
      if (!fresh || !ab) { showToast('No se pudo abrir el libro'); return }
      const updated = { ...fresh, lastOpenedAt: Date.now() }
      await DB.putBook(updated)
      setCurrent({ buffer: ab.slice(0), book: updated })
      reload()
    } catch (e) { showToast('Error: ' + e.message) }
    finally { setBusy(false); setStatus('') }
  }

  // --- Eliminar libros ---
  function deleteBook(book) { setDelAsk(book) }

  // Elimina el libro (y sus copias con el mismo título y autor) en este equipo y
  // deja la marca de borrado en la nube para que se quite en los demás equipos.
  async function deleteEverywhere(book) {
    setDelAsk(null)
    const ids = CLOUD.sameBookIds(book, localBooks, cloudMeta)
    const entry = { ids, key: CLOUD.titleKey(book), title: book.title || 'Libro', author: book.author || '', deletedAt: Date.now() }
    CLOUD.addPendingDelete(entry)
    for (const id of ids) { try { await DB.deleteBookAll(id) } catch {} }
    await reload()
    if (user && FB.isCloudOn()) {
      CLOUD.flushPendingDeletes(user.uid, cloudMeta)
      showToast(navigator.onLine === false
        ? 'Libro eliminado · se borrará en tus otros equipos al volver la conexión'
        : 'Libro eliminado en todos tus equipos')
    } else {
      showToast('Libro eliminado · se borrará en tus otros equipos cuando actives la sincronización')
    }
  }

  // Solo en este equipo: el libro sigue en tu nube y en tus otros equipos.
  async function deleteHereOnly(book) {
    setDelAsk(null)
    await DB.deleteBookAll(book.id); await reload(); showToast('Libro quitado de este equipo')
  }

  // --- Portadas ---
  function changeCover(book) { pendingCoverBook.current = book; coverInput.current?.click() }
  async function onPickCover(ev) {
    const f = ev.target.files?.[0]; ev.target.value = ''
    const book = pendingCoverBook.current; pendingCoverBook.current = null
    if (!f || !book) return
    setBusy(true); setStatus('Guardando portada…')
    try {
      const dataUrl = await makeThumbDataUrl(f, 600)        // miniatura local nítida
      await DB.putCover(book.id, await dataUrlToBlob(dataUrl))
      // Asegurar que el libro exista localmente (si era solo de la nube, igual guardamos la portada)
      if (!(await DB.getBook(book.id)) && book.cloudOnly) {
        await DB.putBook({ id: book.id, title: book.title, author: book.author || '', addedAt: Date.now(), lastOpenedAt: 0, progress: book.progress || null, bookmarks: [], highlights: [], markers: [] })
      }
      setCoverVer((v) => v + 1)
      await reload()
      if (user && FB.isCloudOn()) { try { await CLOUD.pushCover(user.uid, book.id, await makeThumbDataUrl(f, 420)) } catch {} }
      showToast('Portada actualizada')
    } catch (e) { showToast('No se pudo cambiar la portada: ' + e.message) }
    finally { setBusy(false); setStatus('') }
  }

  // --- Progreso / marcadores ---
  async function saveProgress(bookId, prog) {
    const b = await DB.getBook(bookId); if (!b) return
    b.progress = { updatedAt: Date.now(), ...prog, device: CLOUD.deviceId(), bookId }
    await DB.putBook(b)
    setLocalBooks((prev) => prev.map((x) => (x.id === bookId ? b : x)))
    if (user && FB.isCloudOn()) { try { await CLOUD.pushProgress(user.uid, b) } catch {} }
  }
  async function addBookmark(bookId, bm) {
    const b = await DB.getBook(bookId); if (!b) return
    b.bookmarks = [...(b.bookmarks || []).filter((x) => x.id !== bm.id), bm]
    await DB.putBook(b)
    if (current?.book.id === bookId) setCurrent((c) => ({ ...c, book: b }))
    showToast('Marcador guardado')
    if (user && FB.isCloudOn()) { try { await CLOUD.pushBookmarks(user.uid, b) } catch {} }
  }
  async function removeBookmark(bookId, id) {
    const b = await DB.getBook(bookId); if (!b) return
    b.bookmarks = (b.bookmarks || []).filter((x) => x.id !== id)
    await DB.putBook(b)
    if (current?.book.id === bookId) setCurrent((c) => ({ ...c, book: b }))
    if (user && FB.isCloudOn()) { try { await CLOUD.pushBookmarks(user.uid, b) } catch {} }
  }

  // --- Subrayados y notas ---
  async function saveHighlight(bookId, hl) {
    const b = await DB.getBook(bookId); if (!b) return
    b.highlights = [...(b.highlights || []).filter((x) => x.id !== hl.id), hl]
    await DB.putBook(b)
    if (current?.book.id === bookId) setCurrent((c) => ({ ...c, book: b }))
    if (user && FB.isCloudOn()) { try { await CLOUD.pushHighlights(user.uid, b) } catch {} }
  }
  async function removeHighlight(bookId, id) {
    const b = await DB.getBook(bookId); if (!b) return
    b.highlights = (b.highlights || []).filter((x) => x.id !== id)
    await DB.putBook(b)
    if (current?.book.id === bookId) setCurrent((c) => ({ ...c, book: b }))
    if (user && FB.isCloudOn()) { try { await CLOUD.pushHighlights(user.uid, b) } catch {} }
  }

  // --- Señaladores (marca de lectura en una palabra) ---
  async function saveMarker(bookId, m) {
    const b = await DB.getBook(bookId); if (!b) return
    b.markers = [...(b.markers || []).filter((x) => x.id !== m.id), m]
    await DB.putBook(b)
    if (current?.book.id === bookId) setCurrent((c) => ({ ...c, book: b }))
    showToast('Señal colocada')
    if (user && FB.isCloudOn()) { try { await CLOUD.pushMarkers(user.uid, b) } catch {} }
  }
  async function removeMarker(bookId, id) {
    const b = await DB.getBook(bookId); if (!b) return
    b.markers = (b.markers || []).filter((x) => x.id !== id)
    await DB.putBook(b)
    if (current?.book.id === bookId) setCurrent((c) => ({ ...c, book: b }))
    if (user && FB.isCloudOn()) { try { await CLOUD.pushMarkers(user.uid, b) } catch {} }
  }

  // --- Respaldo JSON ---
  async function exportAll(includeEpubs) {
    setBackupModal(false); setBusy(true)
    try {
      setStatus('Generando respaldo…')
      const count = await downloadBackup(includeEpubs, (i, t) => setStatus(`Respaldando ${i}/${t}…`))
      showToast(`Respaldo listo (${count} libros)`)
    } catch (e) { showToast('Error: ' + e.message) }
    finally { setBusy(false); setStatus('') }
  }
  async function onPickBackup(ev) {
    const f = ev.target.files?.[0]; ev.target.value = ''
    if (!f) return
    setBusy(true)
    try {
      setStatus('Restaurando respaldo…')
      const r = await importBackupFile(f, (i, t) => setStatus(`Restaurando ${i}/${t}…`))
      await reload()
      showToast(`Restaurado: ${r.imported} nuevos, ${r.updated} actualizados`)
    } catch (e) { showToast('Error: ' + e.message) }
    finally { setBusy(false); setStatus('') }
  }

  async function doInstall() {
    setMenu(false)
    const e = installEvt.current
    if (!e) { showToast('Usa el menú del navegador → “Instalar app”'); return }
    e.prompt(); await e.userChoice; installEvt.current = null; setCanInstall(false)
  }

  const synced = !!user && FB.isCloudOn()

  // --- Lector ---
  if (current) {
    return (
      <Reader
        buffer={current.buffer}
        book={current.book}
        onSaveProgress={saveProgress}
        onAddBookmark={addBookmark}
        onRemoveBookmark={removeBookmark}
        onSaveHighlight={saveHighlight}
        onRemoveHighlight={removeHighlight}
        onSaveMarker={saveMarker}
        onRemoveMarker={removeMarker}
        onSync={syncBookNow}
        syncEnabled={synced}
        remoteProgress={synced ? CLOUD.bestRemoteFor(current.book, cloudMeta) : null}
        onBack={() => { const id = current.book.id; setCurrent(null); reload(); syncBookNow(id) }}
      />
    )
  }

  return (
    <div className="app" onClick={() => menu && setMenu(false)}>
      <div className="topbar">
        <h1 className="apptitle">Mi Lector</h1>
        <div className="spacer" />
        {busy && <span className="status"><span className="spinner" /> <span className="status-txt">{status}</span></span>}
        {!busy && synced && (
          <button className="icon" onClick={syncNow} title="Sincronizar ahora"><Icon name="sync" /></button>
        )}
        {!busy && !synced && (
          <button className="icon muted" onClick={enableSync} title="Activar sincronización"><Icon name="cloud" /></button>
        )}
        <div className="menuwrap" onClick={(e) => e.stopPropagation()}>
          <button className="icon" onClick={() => setMenu((m) => !m)} title="Menú"><Icon name="more" /></button>
          {menu && (
            <div className="menu">
              {canInstall && <><button onClick={doInstall}>Instalar app</button><div className="sep" /></>}
              {!synced
                ? <button onClick={enableSync}>Activar sincronización</button>
                : <button onClick={disableSync}>Desactivar sincronización</button>}
              <div className="sep" />
              <button onClick={() => { setMenu(false); setBackupModal(true) }}>Exportar respaldo (JSON)</button>
              <button onClick={() => { setMenu(false); importInput.current?.click() }}>Restaurar respaldo (JSON)</button>
            </div>
          )}
        </div>
      </div>

      <div className="content"><Library books={books} coverVer={coverVer} onOpen={openBook} onDelete={deleteBook} onChangeCover={changeCover} /></div>

      <button className="fab" onClick={() => fileInput.current?.click()}><Icon name="plus" size={20} stroke={2.2} /> Agregar</button>

      <input ref={fileInput} type="file" accept=".epub,application/epub+zip" multiple style={hiddenInput} onChange={onPickEpubs} />
      <input ref={importInput} type="file" accept="application/json,.json" style={hiddenInput} onChange={onPickBackup} />
      <input ref={coverInput} type="file" accept="image/*" style={hiddenInput} onChange={onPickCover} />

      {backupModal && (
        <div className="modal-bg" onClick={() => setBackupModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Exportar respaldo</h3>
            <p>Guarda un archivo <b>.json</b> con tus libros, progreso y marcadores. Elige qué incluir:</p>
            <div className="opt">
              <button onClick={() => exportAll(true)}>Todo (libros + progreso)</button>
              <button className="ghost" onClick={() => exportAll(false)}>Solo datos (progreso y marcadores)</button>
            </div>
            <button className="ghost close btn-full" onClick={() => setBackupModal(false)}>Cancelar</button>
          </div>
        </div>
      )}

      {configModal && (
        <div className="modal-bg" onClick={() => setConfigModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Configurar Firebase</h3>
            <p>Pega aquí el bloque <b>firebaseConfig</b> que te da Firebase (Configuración del
              proyecto → Tus apps → SDK). Se guarda solo en este navegador.</p>
            <textarea className="ta" placeholder={'const firebaseConfig = {\n  apiKey: "...",\n  projectId: "...",\n  appId: "..."\n};'}
              value={cfgText} onChange={(e) => setCfgText(e.target.value)} />
            <div style={{ height: 12 }} />
            <button className="btn-full" onClick={saveConfig} disabled={!cfgText.trim()}>Guardar</button>
            <button className="ghost close btn-full" onClick={() => setConfigModal(false)}>Cancelar</button>
          </div>
        </div>
      )}

      {authModal && (
        <div className="modal-bg" onClick={() => setAuthModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Entrar a la sincronización</h3>
            <p>Usa el mismo correo y contraseña en todos tus dispositivos para compartir tu
              biblioteca y tu última página leída.</p>
            <input type="email" placeholder="correo@ejemplo.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            <div style={{ height: 10 }} />
            <input type="password" placeholder="contraseña (mín. 6 caracteres)" value={pass} onChange={(e) => setPass(e.target.value)} />
            <div style={{ height: 14 }} />
            <button className="btn-full" onClick={() => doAuth(false)} disabled={busy}>Entrar</button>
            <button className="ghost btn-full" onClick={() => doAuth(true)} disabled={busy} style={{ marginTop: 8 }}>Crear cuenta nueva</button>
            <button className="ghost close btn-full" onClick={() => setAuthModal(false)}>Cancelar</button>
          </div>
        </div>
      )}

      {delAsk && (() => {
        const copies = CLOUD.sameBookIds(delAsk, localBooks, cloudMeta).length - 1
        return (
          <div className="modal-bg" onClick={() => setDelAsk(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <h3>Eliminar libro</h3>
              <p>¿Eliminar <b>“{delAsk.title}”</b> de tu biblioteca? Se borran también su progreso,
                marcadores, subrayados y notas{synced ? ', aquí y en todos tus equipos al sincronizar' : ''}.
                {copies > 0 && <> También se quitará{copies > 1 ? 'n' : ''} {copies} copia{copies > 1 ? 's' : ''} del mismo libro.</>}
                {!synced && <> Tus otros equipos lo borrarán cuando actives la sincronización.</>}</p>
              <div className="opt">
                <button className="btn-full btn-del" onClick={() => deleteEverywhere(delAsk)}>
                  <Icon name="trash" size={17} /> {synced ? 'Eliminar en todos mis equipos' : 'Eliminar'}
                </button>
                {!delAsk.cloudOnly && synced && (
                  <button className="ghost btn-full" onClick={() => deleteHereOnly(delAsk)}>Quitar solo de este equipo</button>
                )}
              </div>
              <button className="ghost close btn-full" onClick={() => setDelAsk(null)}>Cancelar</button>
            </div>
          </div>
        )
      })()}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

function traducirError(msg) {
  const m = String(msg)
  if (m.includes('auth/invalid-email')) return 'El correo no es válido'
  if (m.includes('auth/invalid-credential') || m.includes('wrong-password') || m.includes('user-not-found')) return 'Correo o contraseña incorrectos'
  if (m.includes('auth/email-already-in-use')) return 'Ese correo ya tiene cuenta; usa “Entrar”'
  if (m.includes('auth/weak-password')) return 'La contraseña debe tener al menos 6 caracteres'
  if (m.includes('auth/network-request-failed')) return 'Sin conexión a internet'
  if (m.includes('auth/unauthorized-domain') || m.includes('unauthorized-domain')) return 'Agrega este dominio en Firebase → Authentication → Dominios autorizados'
  if (m.includes('configuration-not-found') || m.includes('operation-not-allowed')) return 'Habilita Correo/contraseña en Firebase → Authentication'
  return 'Error: ' + m
}
