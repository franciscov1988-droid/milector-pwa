import { useState } from 'react'
import BookCover from './BookCover.jsx'
import Icon from './Icons.jsx'
import { cleanTitle } from '../lib/cover.js'

function Progress({ pct }) {
  if (!pct) return <div className="prog none">Nuevo</div>
  if (pct >= 99.5) return <div className="prog done">Terminado</div>
  return (
    <div className="prog">
      <div className="bar"><div style={{ width: `${Math.min(100, pct)}%` }} /></div>
      <span>{Math.round(pct)}%</span>
    </div>
  )
}

export default function Library({ books, coverVer, onOpen, onDelete, onChangeCover }) {
  const [q, setQ] = useState('')
  const [menuFor, setMenuFor] = useState(null)

  if (!books.length) {
    return (
      <div className="wrap">
        <div className="empty">
          <div className="big"><Icon name="list" size={40} stroke={1.4} /></div>
          <p>Tu biblioteca está vacía.</p>
          <p>Pulsa <b>Agregar</b> para importar un libro EPUB, o restaura un respaldo desde el menú.</p>
        </div>
      </div>
    )
  }

  const current = books[0]
  const pct = current.progress?.percent || 0
  const term = q.trim().toLowerCase()
  const list = term
    ? books.filter((b) => `${b.title} ${b.author || ''}`.toLowerCase().includes(term))
    : books

  return (
    <div className="wrap" onClick={() => menuFor && setMenuFor(null)}>
      {!term && (
        <section className="continue" onClick={() => onOpen(current)}>
          <div className="c-cover"><BookCover book={current} ver={coverVer} /></div>
          <div className="c-info">
            <div className="eyebrow">{pct > 0 ? 'Seguir leyendo' : 'Empezar a leer'}</div>
            <div className="bt">{cleanTitle(current.title)}</div>
            {current.author && <div className="au">{current.author}</div>}
            <Progress pct={pct} />
          </div>
        </section>
      )}

      <div className="libhead">
        <h2>Biblioteca</h2>
        <span>{books.length} {books.length === 1 ? 'libro' : 'libros'}</span>
      </div>
      <label className="search">
        <Icon name="search" size={18} />
        <input type="search" placeholder="Buscar por título o autor" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>

      {list.length === 0 && <p className="hint center-text">No hay libros que coincidan.</p>}
      <div className="grid">
        {list.map((b) => (
          <div className={`book ${b.cloudOnly ? 'cloud' : ''}`} key={b.id}>
            <div className="cov" onClick={() => onOpen(b)}>
              <BookCover book={b} ver={coverVer} />
              {b.cloudOnly && <span className="cloud-tag" title="Está en tu nube; agrega el archivo en este equipo"><Icon name="cloud" size={15} /></span>}
            </div>
            <div className="bk-meta">
              <div className="bk-text" onClick={() => onOpen(b)}>
                <div className="title">{cleanTitle(b.title)}</div>
                {b.author && <div className="author">{b.author}</div>}
              </div>
              <button className="icon more" title="Opciones"
                onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === b.id ? null : b.id) }}>
                <Icon name="more" size={18} />
              </button>
              {menuFor === b.id && (
                <div className="bk-menu" onClick={(e) => e.stopPropagation()}>
                  <button onClick={() => { setMenuFor(null); onChangeCover(b) }}><Icon name="image" size={17} /> Cambiar portada</button>
                  {!b.cloudOnly && <button className="danger" onClick={() => { setMenuFor(null); onDelete(b) }}><Icon name="trash" size={17} /> Quitar de este dispositivo</button>}
                </div>
              )}
            </div>
            <Progress pct={b.progress?.percent || 0} />
          </div>
        ))}
      </div>
    </div>
  )
}
