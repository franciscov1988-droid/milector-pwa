// Sincronización con Firebase usando SOLO Firestore (gratis, sin facturación):
// progreso, marcadores y metadatos (título/autor). Los archivos EPUB se manejan
// localmente / por respaldo JSON, no se suben a la nube.

import * as DB from './db.js'
import * as FB from './firebase.js'
import { makeThumbDataUrl, dataUrlToBlob } from './coverUtil.js'

// Registra/actualiza un libro en la nube (sus datos + miniatura de portada, no el archivo).
export async function uploadBook(uid, book) {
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
    if (!r) return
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
  return { remotes, pulled, localCount: locals.length }
}
