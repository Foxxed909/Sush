import React from 'react'
import ReactDOM from 'react-dom/client'
import { initUserScope } from './lib/userScope'
// Install the per-user localStorage scope BEFORE App renders — every Sush key
// read after this point is transparently namespaced to the signed-in identity.
initUserScope()

import App from './App'
import PopoutThread from './components/PopoutThread'
import './index.css'

// A thread popped out into its own window loads the same page with
// #popout=<tabId>, and renders only that thread's terminal.
const popout = new URLSearchParams(location.hash.slice(1))
ReactDOM.createRoot(document.getElementById('root')).render(
  popout.get('popout') ? <PopoutThread tabId={popout.get('popout')} title={popout.get('title') || ''} /> : <App />
)
