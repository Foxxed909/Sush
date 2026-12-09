import React, { Suspense, useEffect, useState } from 'react'
import { getTheme } from '../themes'
import { parseStoredObject } from '../lib/storage'
import { clampLineHeight, resolveFontFamily } from '../lib/terminalPrefs'
import { applyUiPrefs } from '../lib/uiPrefs'
import TrafficLights from './shell/TrafficLights'

const Terminal = React.lazy(() => import('./Terminal'))

// One thread in its own window. It attaches to the running PTY; closing the
// window leaves the thread running in the main window.
export default function PopoutThread({ tabId, title }) {
  const [settings] = useState(() => parseStoredObject(localStorage.getItem('sush-settings')))
  const [exited, setExited] = useState(false)
  const theme = getTheme(settings.themeId)
  useEffect(() => {
    applyUiPrefs(settings)
    document.title = title ? `${title} — Sush` : 'Sush'
  }, [settings, title])
  useEffect(() => window.sush?.onPtyExit?.(({ tabId: id }) => { if (id === tabId) setExited(true) }), [tabId])

  return (
    <div className="sush-app-bg sush-t3 popout-thread" style={{ background: theme.xterm?.background || '#0d0d0d' }}>
      <header className="popout-bar">
        <TrafficLights />
        <span className="popout-title">{title || 'Thread'}</span>
        {exited && <span className="popout-note">Session ended</span>}
      </header>
      <div className="popout-body">
        <Suspense fallback={null}>
          <Terminal
            tabId={tabId}
            theme={theme}
            active
            attachOnly
            fontSize={settings.fontSize ?? 14}
            fontFamily={resolveFontFamily(settings.fontFamily)}
            lineHeight={clampLineHeight(settings.lineHeight)}
            cursorStyle={settings.cursorStyle ?? 'block'}
            persistScrollback={false}
            onReady={state => { if (state?.status === 'exited') setExited(true) }}
          />
        </Suspense>
      </div>
    </div>
  )
}
