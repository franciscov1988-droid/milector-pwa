// Letra de lectura incluida en la app (funciona sin internet): Literata, una serif
// pensada para leer en pantalla, de aspecto parecido a la de los lectores electrónicos.
import lit400 from '@fontsource/literata/files/literata-latin-400-normal.woff2?url'
import lit400i from '@fontsource/literata/files/literata-latin-400-italic.woff2?url'
import lit700 from '@fontsource/literata/files/literata-latin-700-normal.woff2?url'
import lit700i from '@fontsource/literata/files/literata-latin-700-italic.woff2?url'

function abs(u) { try { return new URL(u, document.baseURI).href } catch { return u } }

export const FONT_FACES = [
  [lit400, 400, 'normal'], [lit400i, 400, 'italic'], [lit700, 700, 'normal'], [lit700i, 700, 'italic']
].map(([u, w, st]) => `@font-face{font-family:"MLT Literata";src:url("${abs(u)}") format("woff2");font-weight:${w};font-style:${st};font-display:swap;}`).join('\n')

// También para la interfaz (títulos de la biblioteca, menú Aa, etc.)
export function installAppFonts() {
  const st = document.createElement('style')
  st.textContent = FONT_FACES
  document.head.appendChild(st)
}
