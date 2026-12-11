// Sincronización con Firebase usando SOLO Firestore (gratis, sin facturación):
// progreso, marcadores y metadatos (título/autor). Los archivos EPUB se manejan
// localmente / por respaldo JSON, no se suben a la nube.

import * as DB from './db.js'
import * as FB from './firebase.js'
import { makeThumbDataUrl, dataUrlToBlob } from './coverUtil.js'

// Registra/actualiza un libro en la nube (sus datos + miniatura de portada, no el archivo).
// Con revive: true quita la marca de borrado (el libro se volvió a agregar después
// de eliminarlo). Sin esa opción nunca se toca la marca, para que un equipo que aún
// tenía el libro no lo "resucite" al sincronizar.
export async function uploadBook(uid, book, { revive = false } = {}) {
  const data = {
    title: book.title || 'Libro',
    author: book.author || '',
    progress: book.progress || null,
    bookmarks: book.bookmarks || [],
    highlights: book.highlights || [],
    markers: book.markers || [],
    updatedAt: Date.now()
  }
  if (book.progress) data.progressByDevice = { [deviceId()]: book.progress }
  if (revive) { data.deleted = false; data.deletedAt = FB.removeField() }
  try {
    const cv = await DB.getCover(book.id)
    if (cv) data.coverThumb = await makeThumbDataUrl(cv)
  } catch {}
  await FB.cloudSetBookMeta(uid, book.id, data)
}

// Sube/actualiza solo la miniatura de portada.
export async function pushCover(uid, bookId, dataUrl) {
  await FB.cloudSetBookMeta(uid, bookId, { coverThumb: dataUrl, updatedAt: Date.now() })
}

export async function pushProgress(uid, book) {
  const prog = book.progress || null
  const data = {
    title: book.title || 'Libro',
    author: book.author || '',
    progress: prog,
    updatedAt: Date.now()
  }
  // Cada dispositivo escribe además en su propia casilla: así una escritura vieja
  // (por ejemplo, una que quedó en cola sin internet) nunca borra la de otro equipo.
  if (prog) data.progressByDevice = { [deviceId()]: prog }
  await FB.cloudSetBookMeta(uid, book.id, data)
}

export async function pushBookmarks(uid, book) {
  await FB.cloudSetBookMeta(uid, book.id, { bookmarks: book.bookmarks || [], updatedAt: Date.now() })
}

export async function pushHighlights(uid, book) {
  await FB.cloudSetBookMeta(uid, book.id, { highlights: book.highlights || [], updatedAt: Date.now() })
}

export async function pushMarkers(uid, book) {
  await FB.cloudSetBookMeta(uid, book.id, { markers: book.markers || [], updatedAt: Date.now() })
}

// Identificador de este dispositivo (para no avisarte de tus propios cambios).
const DEVICE_KEY = 'milector_device_id'
export function deviceId() {
  let id = localStorage.getItem(DEVICE_KEY)
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/-/g, '').slice(0, 16)
    localStorage.setItem(DEVICE_KEY, id)
  }
  return id
}

// Devuelve la posición MÁS RECIENTE entre dos (la última página que leíste, en
// cualquier dispositivo). Antes ganaba el porcentaje más alto, y eso impedía que
// llegara la página nueva cuando el otro equipo calculaba el % de otra forma o
// cuando retrocedías en el libro.
export function newerProgress(a, b) {
  if (!a) return b || null
  if (!b) return a
  return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a
}
// Se mantiene el nombre anterior por compatibilidad.
export const bestProgress = newerProgress

// Posición más reciente guardada en un documento de la nube (todas las casillas).
export function remoteProgressOf(remote) {
  if (!remote) return null
  let best = remote.progress || null
  for (const p of Object.values(remote.progressByDevice || {})) best = newerProgress(best, p)
  return best
}

// Clave para reconocer el mismo libro aunque el archivo no sea idéntico byte a byte
// (otra descarga u otra conversión del mismo EPUB da otro hash).
function norm(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\.epub$/, '').replace(/[_\W]+/g, ' ').trim()
}
export function titleKey(book) {
  const t = norm(book?.title)
  if (!t || t.length < 3 || t === 'libro') return null
  return t + '|' + norm(book?.author)
}

// La posición más reciente de un libro en la nube: la de su propio documento y la
// de otras copias del mismo libro (mismo título y autor). Si viene de otra copia, se
// marca con fromOtherCopy para no usar su CFI (las ubicaciones exactas pueden variar).
export function bestRemoteFor(book, cloudMap, extraRemote) {
  let best = null
  const key = titleKey(book)
  const consider = (r) => {
    if (!r || r.deleted) return
    const p = remoteProgressOf(r)
    if (!p) return
    const same = r.id === book.id
    const cand = same ? p : { ...p, fromOtherCopy: true }
    best = newerProgress(best, cand)
  }
  for (const r of Object.values(cloudMap || {})) {
    if (r.id === book.id || (key && titleKey(r) === key)) consider(r)
  }
  if (extraRemote) consider({ ...extraRemote, id: book.id })
  return best
}

// Aplica un libro remoto (de Firestore) sobre el local: la posición más reciente gana,
// marcadores por unión. Solo afecta libros que ya existen en este dispositivo.
export async function applyRemoteBook(remote) {
  if (!remote || remote.deleted) return false
  const local = await DB.getBook(remote.id)
  if (!local) return false
  let changed = false

  const rp = remoteProgressOf(remote), lp = local.progress
  if (rp && newerProgress(lp, rp) === rp && rp !== lp) { local.progress = rp; changed = true }

  // Portada: si llegó una miniatura y aquí no hay portada, guardarla.
  if (remote.coverThumb) {
    try { const has = await DB.getCover(remote.id); if (!has) await DB.putCover(remote.id, await dataUrlToBlob(remote.coverThumb)) } catch {}
  }

  const ids = new Map((local.bookmarks || []).map((b) => [b.id, b]))
  for (const bm of remote.bookmarks || []) ids.set(bm.id, bm)
  local.bookmarks = [...ids.values()]

  // Subrayados y notas: unión por id; si ambos tienen el mismo id, gana el más reciente.
  const hid = new Map((local.highlights || []).map((h) => [h.id, h]))
  for (const rh of remote.highlights || []) {
    const ex = hid.get(rh.id)
    if (!ex || (rh.updatedAt || rh.createdAt || 0) >= (ex.updatedAt || ex.createdAt || 0)) hid.set(rh.id, rh)
  }
  local.highlights = [...hid.values()]

  // Señaladores: unión por id
  const mid = new Map((local.markers || []).map((m) => [m.id, m]))
  for (const rm of remote.markers || []) mid.set(rm.id, rm)
  local.markers = [...mid.values()]

  if (changed || (remote.bookmarks || []).length || (remote.highlights || []).length || (remote.markers || []).length) await DB.putBook(local)
  return changed
}

// Al iniciar sesión: registra en la nube los libros locales que falten.
export async function uploadMissing(uid, remoteIds, onProgress) {
  const locals = await DB.getAllBooks()
  let i = 0, uploaded = 0
  for (const b of locals) {
    onProgress?.(++i, locals.length, b.title)
    if (!remoteIds.has(b.id)) { await uploadBook(uid, b); uploaded++ }
  }
  return uploaded
}

// Sincronización COMPLETA bidireccional (botón "Sincronizar"):
//   1) baja todos los libros de la nube y aplica a los locales la última posición;
//   2) sube todos los locales (ya fusionados) para dejar la nube al día.
// Devuelve los remotos (para refrescar la biblioteca) y cuántos se actualizaron.
export async function syncAll(uid, onProgress) {
  onProgress?.('Descargando', 0, 1)
  const remotes = await FB.cloudGetAllBooks(uid)
  const map = {}; for (const r of remotes) map[r.id] = r
  flushPendingDeletes(uid, map)   // sin esperar: sin internet quedaría en cola
  const del = await applyDeletions(uid, map)
  let pulled = 0
  for (const r of remotes) {
    try { if (await applyRemoteBook(r)) pulled++ } catch {}
  }
  const locals = await DB.getAllBooks()
  let i = 0
  for (const b of locals) {
    onProgress?.('Subiendo', ++i, locals.length)
    try { await uploadBook(uid, b) } catch {}
  }
  return { remotes, pulled, localCount: locals.length, removed: del.removed }
}

// ---------------------------------------------------------------------------
// Eliminar libros en todos los equipos
//
// Al eliminar, el documento del libro en Firestore no se borra: se deja una marca
// (deleted + deletedAt) sin progreso, marcadores ni portada. Cada equipo, al ver la
// marca, borra su copia local si la tenía desde ANTES de la fecha de borrado. Si
// después vuelves a agregar el libro (o lo restauras de un respaldo), ese equipo
// quita la marca y el libro vuelve a sincronizarse con normalidad.
// La marca también alcanza a las copias del mismo libro (mismo título y autor).

export function isDeleted(r) { return !!(r && r.deleted) }

// Desde cuándo está el libro en este equipo (agregado o restaurado).
export function localSince(b) { return Math.max(b?.addedAt || 0, b?.restoredAt || 0) }

export function tombstonesOf(map) {
  const out = []
  for (const r of Object.values(map || {})) {
    if (r && r.deleted) out.push({ id: r.id, key: titleKey(r), deletedAt: r.deletedAt || r.updatedAt || 0 })
  }
  return out
}

// Qué hacer con un libro local frente a las marcas de borrado:
//   'delete'  → se eliminó en otro equipo después de que lo agregaste aquí
//   'revive'  → su documento está marcado, pero lo agregaste aquí después
//   null      → nada
export function deletionAction(book, tombs) {
  if (!book || !tombs?.length) return null
  const key = titleKey(book)
  let latest = 0, ownTomb = false
  for (const t of tombs) {
    const same = t.id === book.id
    if (same || (key && t.key === key)) {
      latest = Math.max(latest, t.deletedAt || 0)
      if (same) ownTomb = true
    }
  }
  if (!latest) return null
  if (localSince(book) < latest) return 'delete'
  return ownTomb ? 'revive' : null
}

// Aplica en este equipo los borrados hechos en otros. Devuelve los libros quitados.
export async function applyDeletions(uid, map) {
  const tombs = tombstonesOf(map)
  const removed = [], revived = []
  if (!tombs.length) return { removed, revived }
  for (const b of await DB.getAllBooks()) {
    const act = deletionAction(b, tombs)
    if (act === 'delete') { await DB.deleteBookAll(b.id); removed.push(b) }
    else if (act === 'revive' && uid) { try { await uploadBook(uid, b, { revive: true }); revived.push(b) } catch {} }
  }
  return { removed, revived }
}

// Todos los ids que pertenecen al mismo libro (el propio + copias con igual título y
// autor), en este equipo y en la nube.
export function sameBookIds(book, localBooks, cloudMap) {
  const ids = new Set([book.id])
  const key = titleKey(book)
  if (key) {
    for (const b of localBooks || []) if (titleKey(b) === key) ids.add(b.id)
    for (const r of Object.values(cloudMap || {})) if (!r.deleted && titleKey(r) === key) ids.add(r.id)
  }
  return [...ids]
}

// Borrados pendientes de subir a la nube (sin conexión o con la sincronización
// apagada). Se guardan en el equipo y se envían en cuanto se pueda.
const PENDING_KEY = 'milector_pending_deletes'
export function pendingDeletes() {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY)) || [] } catch { return [] }
}
function savePending(list) {
  if (list.length) localStorage.setItem(PENDING_KEY, JSON.stringify(list))
  else localStorage.removeItem(PENDING_KEY)
}
export function addPendingDelete(entry) {
  const list = pendingDeletes().filter((e) => !(e.ids || []).some((id) => entry.ids.includes(id)))
  list.push(entry)
  savePending(list)
}
// Libros que no deben mostrarse aunque la nube aún no haya recibido el borrado.
export function isPendingDeleted(r) {
  const key = titleKey(r)
  return pendingDeletes().some((e) => (e.ids || []).includes(r.id) || (key && e.key === key))
}

// Si vuelves a agregar un libro antes de que su borrado llegara a la nube, se
// cancela ese borrado pendiente.
export function dropPendingFor(book) {
  const key = titleKey(book)
  savePending(pendingDeletes().filter((e) => !((e.ids || []).includes(book.id) || (key && e.key === key))))
}

let flushing = null
export function flushPendingDeletes(uid, cloudMap) {
  if (!uid) return Promise.resolve(0)
  if (flushing) return flushing
  flushing = (async () => {
    let done = 0
    for (const e of pendingDeletes()) {
      const ids = new Set(e.ids || [])
      if (e.key) for (const r of Object.values(cloudMap || {})) if (!r.deleted && titleKey(r) === e.key) ids.add(r.id)
      try {
        // Con la caché persistente, la marca queda en cola aunque no haya internet;
        // la promesa se cumple cuando la nube la confirma.
        await Promise.all([...ids].map((id) => FB.cloudMarkDeleted(uid, id, e)))
        savePending(pendingDeletes().filter((x) => x.deletedAt !== e.deletedAt || x.key !== e.key))
        done++
      } catch { /* se reintenta en la próxima sincronización */ }
    }
    return done
  })().finally(() => { flushing = null })
  return flushing
}
