// Interface preferences: animation speed, corner style, density, scale and
// sidebar row detail. Each one drives the CSS tokens in index.css, so the
// whole app follows without per-component code.

export const UI_PREFS = {
  motionSpeed: { default: 'standard', options: [['relaxed', 'Relaxed'], ['standard', 'Standard'], ['snappy', 'Snappy']] },
  cornerStyle: { default: 'standard', options: [['square', 'Square'], ['standard', 'Standard'], ['round', 'Round']] },
  density: { default: 'comfortable', options: [['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']] },
  uiScale: { default: 100, options: [[90, '90%'], [100, '100%'], [110, '110%'], [125, '125%']] },
  sidebarDetail: { default: 'full', options: [['full', 'Full'], ['title', 'Title only']] }
}

const MOTION = { relaxed: 1.3, standard: 1, snappy: 0.65 }
const CORNERS = { square: 0.4, standard: 1, round: 1.45 }
const DURATIONS = { '--dur-instant': 80, '--dur-quick': 120, '--dur-base': 180, '--dur-enter': 240, '--dur-sheet': 320, '--dur-exit': 150, '--dur-fast': 140, '--dur-med': 260 }
const RADII = { '--r-xs': 4, '--r-sm': 6, '--r-md': 9, '--r-lg': 12, '--r-xl': 15, '--r-btn': 9 }

export function uiPref(settings, key) {
  const value = settings?.[key]
  const spec = UI_PREFS[key]
  return spec.options.some(([v]) => v === value) ? value : spec.default
}

// The CSS for a set of preferences. Durations only apply while motion is not
// reduced, so the OS setting and Reduce motion always win.
export function uiTokenCss(settings = {}) {
  const motion = MOTION[uiPref(settings, 'motionSpeed')]
  const corner = CORNERS[uiPref(settings, 'cornerStyle')]
  const durations = Object.entries(DURATIONS).map(([name, ms]) => `${name}: ${Math.round(ms * motion)}ms;`).join(' ')
  const radii = Object.entries(RADII).map(([name, px]) => `${name}: ${Math.round(px * corner * 10) / 10}px;`).join(' ')
  return `:root { ${radii} }\n@media (prefers-reduced-motion: no-preference) { :root:not(.sush-motion-reduced) { ${durations} } }`
}

export function applyUiPrefs(settings = {}) {
  if (typeof document === 'undefined') return
  let style = document.getElementById('sush-ui-prefs')
  if (!style) {
    style = document.createElement('style')
    style.id = 'sush-ui-prefs'
    document.head.appendChild(style)
  }
  style.textContent = uiTokenCss(settings)
  const root = document.documentElement
  root.dataset.density = uiPref(settings, 'density')
  root.dataset.sidebarDetail = uiPref(settings, 'sidebarDetail')
  window.sush?.setUiScale?.(uiPref(settings, 'uiScale') / 100)
}
