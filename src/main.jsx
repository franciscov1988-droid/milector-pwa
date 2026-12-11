import React from 'react'
import ReactDOM from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './App.jsx'
import { installAppFonts } from './lib/fonts.js'
import './styles.css'

installAppFonts()

// Actualiza la app sola cuando hay una versión nueva publicada, para que todos tus
// dispositivos usen la misma lógica de sincronización.
registerSW({ immediate: true })

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
