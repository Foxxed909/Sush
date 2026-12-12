import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Color, DirectionalLight, PCFSoftShadowMap, Fog, Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  PerspectiveCamera, PlaneGeometry, Raycaster, Scene, Vector2, Vector3, WebGLRenderer
} from 'three'
import Icon from '../Icons'
import ProviderLogo from '../ProviderLogo'
import { agentById } from '../../lib/agents'
import { STATES } from '../../lib/agentActivity'
import { PICKER_PROVIDERS, formatTokens, pickerRows } from '../../lib/nightlyModels'
import {
  WALL_H, WALL_T, buildCampusLayout, buildInteriorLayout, campusLayoutKey, interiorLayoutKey,
  meetingSeat, moveWithCollisions, nearestInteractable
} from '../../lib/officeLayout'
import { deskPeek, levelFor, officeHeadcount, officeState, transcriptTokens } from '../../lib/officeStats'
import { CAMPUS_THEME_KEY, OFFICE_THEMES, loadOfficeThemes, officeTheme, saveOfficeTheme } from '../../lib/officeThemes'
import { threadKey } from '../../lib/shellSidebar'
import { subscribeThreadFeed } from '../../lib/threadFeedStore'
import { terminalTail } from '../../lib/terminalRegistry'
import { workspaceKey } from '../../lib/workspaces'
import {
  backdropTexture, box, buildBench, buildBoard, buildBuilding, buildDesk, buildFlowers, buildInteriorDecor, buildKiosk, buildLampPost,
  buildMeetingTable, buildParticles, buildStatue, buildTree, checkerTexture, disposeTree, hashSeed, lift, mat, openingRing, paintScreen,
  plankTexture, rugTexture, sit, skyTexture, stand, tileTexture, voxelPerson, wallTexture
} from './officeScene'
import './office.css'
import { threadCentered } from '../../lib/shellModes'
import { playChime } from '../../lib/chime'
import { createActiveFrameLoop, watchActivity } from '../../lib/activityScheduling'
import { usePolling } from '../../hooks/usePolling'

// Sush Office — a 3D pixel campus over the same live sessions as every other
// view. One building per project folder; inside, a desk per agent whose
// monitor mirrors its real terminal. Nothing here owns session state: desks
// are tabs, poses are agent states, and "open" / "hire" call the same actions
// as the sidebar and launcher.
//
// Pixel look: the scene renders at 1/PIXEL resolution and is scaled up with
// `image-rendering: pixelated`; all text is crisp DOM positioned on 3D anchors.
// Battery: display-rate frames only while you move or the camera flies;
// otherwise the loop wakes at the ambient rate, and stops when hidden/asleep.

const PIXEL = 2
// Render modes: 'hd' is full-resolution 3D with real shadows and an orbit
// camera; 'pixel' is the original 1/2-res retro look (cheaper on battery).
const RENDER_KEY = 'sush-office-render'
function loadRenderMode() {
  try { return localStorage.getItem(RENDER_KEY) === 'pixel' ? 'pixel' : 'hd' } catch { return 'hd' }
}
const PITCH_MIN = -0.55
const PITCH_MAX = 0.6
// Rotate an (x, z) vector by yaw around +y, matching atan2(x, z) angles.
const spin = (x, z, yaw) => [x * Math.cos(yaw) + z * Math.sin(yaw), -x * Math.sin(yaw) + z * Math.cos(yaw)]
const WALK = 4.4
const RUN = 7.5
const IDLE_FPS = 20 // ambient redraw rate (breathing, glows)
const FX_FPS = 30 // smoother while particles drift
const ZOOM_MIN = 0.55
const ZOOM_MAX = 1.5
const MAP_W = 176
const MAP_H = 128
const ATTENTION = new Set(['waiting', 'limit', 'error'])
const WALK_IN_MS = 2600
const TRIP_MS = 1900
const SEAT = new Vector3(0, 0.05, 0.72)
const SOUND_KEY = 'sush-office-sound'

function loadSound() {
  try { return localStorage.getItem(SOUND_KEY) !== 'off' } catch { return true }
}
const OPENING_MS = 1100
const MAP_KEY = 'sush-office-map'
function loadMapOn() {
  try { return localStorage.getItem(MAP_KEY) !== 'off' } catch { return true }
}

function stateOf(tabId, states, limits, tabs) {
  return officeState(tabs.find(t => t.id === tabId) || { id: tabId }, states, limits)
}
const STATE_COLOR = id => (id === 'limit' ? '#ff9f43' : STATES[id]?.color || STATES.idle.color)

export default function SushOffice({
  tabs = [],
  states = {},
  limits = {},
  accent = '#ff6b9d',
  reduceMotion = false,
  ledger = { agents: {}, offices: {} },
  awardTokens,
  focusTabId = null,
  onFocusMonitor,
  onExitMonitor,
  onEnterTerminal,
  onNewOffice,
  onHire,
  onChat,
  onAgents,
  meetingTabIds = null,
  onMeeting,
  onMeetingType,
  globalChime = false
}) {
  const hostRef = useRef(null)
  const overlayRef = useRef(null)
  const mapRef = useRef(null)
  const engineRef = useRef(null)
  const liveRef = useRef({})
  const [place, setPlace] = useState({ kind: 'campus' })
  const [themes, setThemes] = useState(loadOfficeThemes)
  const [hint, setHint] = useState(null)
  const [hireOpen, setHireOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [tokens, setTokens] = useState({})
  const [sound, setSound] = useState(loadSound)
  const [mapOn, setMapOn] = useState(loadMapOn)
  const [renderMode, setRenderMode] = useState(loadRenderMode)
  const hd = renderMode === 'hd'
  const [toast, setToast] = useState(null)
  const [peekId, setPeekId] = useState(null)
  const [replies, setReplies] = useState({})

  const campusKey = campusLayoutKey(tabs)
  const campus = useMemo(() => buildCampusLayout(tabs), [campusKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const interiorKey = place.kind === 'interior' ? interiorLayoutKey(tabs, place.key) : null
  const interior = useMemo(
    () => (place.kind === 'interior' ? buildInteriorLayout(tabs, place.key) : null),
    [interiorKey] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const layout = interior || campus
  const officeKey = interior?.key || null
  const theme = officeTheme(officeKey ? themes[officeKey] : 'loft')
  const campusTheme = officeTheme(themes[CAMPUS_THEME_KEY])
  const activeTheme = interior ? theme : campusTheme

  // A closed project's building disappears; don't leave the player inside it.
  useEffect(() => {
    if (place.kind === 'interior' && !campus.buildings.some(b => b.key === place.key)) setPlace({ kind: 'campus' })
  }, [campus, place])

  // Who is at the meeting table: this office's agents that the active
  // broadcast reaches.
  const meetingSet = useMemo(() => {
    if (!interior || !Array.isArray(meetingTabIds)) return new Set()
    const here = new Set(interior.desks.filter(d => d.tabId).map(d => d.tabId))
    return new Set(meetingTabIds.filter(id => here.has(id)))
  }, [interior, meetingTabIds])
  const meetingOn = meetingSet.size > 0

  if (engineRef.current) engineRef.current.mapOn = mapOn
  liveRef.current = { tabs, states, limits, focusTabId, onFocusMonitor, onNewOffice, onChat, onAgents, setPlace, setHireOpen, meetingSet, onMeeting, interior }

  // ── Engine: renderer, camera, player, input, loop. Once per accent/motion. ──
  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    let renderer
    try {
      renderer = new WebGLRenderer({ antialias: hd, powerPreference: hd ? 'high-performance' : 'low-power' })
    } catch {
      setFailed(true)
      return undefined
    }
    renderer.setPixelRatio(hd ? Math.min(2, window.devicePixelRatio || 1) : 1)
    if (hd) {
      renderer.shadowMap.enabled = true
      renderer.shadowMap.type = PCFSoftShadowMap
    }
    renderer.domElement.className = `office-canvas${hd ? ' is-hd' : ''}`
    host.appendChild(renderer.domElement)

    const scene = new Scene()
    // Key from above-right, a warm low fill from the front-left (below) so
    // faces and desk fronts aren't black; the decor's light pools do the rest.
    const hemi = new HemisphereLight('#c9d2ff', '#2a2030', 2.0)
    const sun = new DirectionalLight('#ffe9f1', 1.7)
    sun.position.set(6, 14, 9)
    if (hd) {
      // One shadow-casting key light that follows the camera's focus.
      sun.castShadow = true
      sun.shadow.mapSize.set(2048, 2048)
      sun.shadow.bias = -0.0006
      sun.shadow.normalBias = 0.03
      sun.shadow.camera.near = 1
      sun.shadow.camera.far = 60
    }
    const fill = new DirectionalLight('#ffcfb8', 0.7)
    fill.position.set(-8, 5, 12)
    scene.add(hemi, sun, sun.target, fill)
    const camera = new PerspectiveCamera(42, 1, 0.1, 140)
    const player = voxelPerson(accent)
    if (hd) player.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true } })
    scene.add(player)

    const keys = new Set()
    const engine = {
      renderer, scene, camera, player, keys, hemi, sun,
      world: null, layout: null, place: null, pos: { x: 0, z: 0 }, facing: 0, walkPhase: 0,
      dirty: true, nearest: null, lost: false, anchors: new Map(), desks: [], windows: [],
      animations: [], knownBuildings: null, seenDesks: new Map(), camTarget: null, look: null,
      vel: { x: 0, z: 0 }, goal: null, zoom: 1, zoomTarget: 1, fx: null, wave: 0, attnIdx: 0, mapOn: loadMapOn(), mapAt: 0, mapXf: null,
      hd, yaw: 0, yawTarget: 0, pitch: 0, pitchTarget: 0, walls: [], shadowExt: 0
    }
    engineRef.current = engine

    const resize = () => {
      const w = Math.max(1, host.clientWidth)
      const h = Math.max(1, host.clientHeight)
      if (hd) renderer.setSize(w, h, false)
      else renderer.setSize(Math.ceil(w / PIXEL), Math.ceil(h / PIXEL), false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      engine.dirty = true
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()

    const loop = createActiveFrameLoop(frame)
    const kick = loop.kick
    engine.kick = kick

    const interact = (target = engine.nearest) => {
      if (!target) return
      const live = liveRef.current
      if (target.kind === 'session') live.onFocusMonitor?.(target.tabId)
      else if (target.kind === 'enter') live.setPlace({ kind: 'interior', key: target.key })
      else if (target.kind === 'exit') live.setPlace({ kind: 'campus' })
      else if (target.kind === 'hire') live.setHireOpen(true)
      else if (target.kind === 'new-office') live.onNewOffice?.()
      else if (target.kind === 'chat') live.onChat?.()
      else if (target.kind === 'agents') live.onAgents?.()
      else if (target.kind === 'meeting') live.onMeeting?.(live.interior, live.meetingSet.size === 0)
    }
    const MOVE_KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'])
    const flash = (text) => {
      setToast({ text, at: Date.now() })
    }
    // Walk to the next agent (or, on the campus, office) that needs you.
    engine.gotoNext = () => {
      const lay = engine.layout
      const live = liveRef.current
      if (!lay) return
      const flagged = lay.kind === 'interior'
        ? lay.desks.filter(d => d.tabId && ATTENTION.has(stateOf(d.tabId, live.states, live.limits, live.tabs))).map(d => d.id)
        : lay.buildings.filter(b => b.tabIds.some(id => ATTENTION.has(stateOf(id, live.states, live.limits, live.tabs)))).map(b => `door:${b.key}`)
      if (!flagged.length) { flash('Nobody needs you right now'); return }
      const spot = lay.interactables.find(i => i.id === flagged[engine.attnIdx++ % flagged.length])
      if (spot) { engine.goal = { x: spot.x, z: spot.z }; kick() }
    }
    // A crisp 2x PNG of the current view.
    engine.snap = () => {
      try {
        renderer.render(scene, camera)
        const src = renderer.domElement
        const out = document.createElement('canvas')
        out.width = src.width * 2
        out.height = src.height * 2
        const ctx = out.getContext('2d')
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(src, 0, 0, out.width, out.height)
        out.toBlob(blob => {
          if (!blob) return
          const a = document.createElement('a')
          a.href = URL.createObjectURL(blob)
          a.download = `sush-office-${(engine.layout?.label || 'campus').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}.png`
          document.body.appendChild(a)
          a.click()
          a.remove()
          setTimeout(() => URL.revokeObjectURL(a.href), 4000)
          flash('Snapshot saved')
        })
      } catch { flash('Snapshot failed') }
    }
    const onKeyDown = (e) => {
      if (liveRef.current.focusTabId) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (MOVE_KEYS.has(key)) { keys.add(key); e.preventDefault(); kick() }
      if (!e.repeat) {
        if (key === 'q') { engine.wave = performance.now(); kick() }
        else if (key === 'n') { e.preventDefault(); engine.gotoNext() }
        else if (key === 't') { e.preventDefault(); liveRef.current.cycleTheme?.() }
        else if (key === 'm') { e.preventDefault(); liveRef.current.toggleMap?.() }
        else if (key === 'p') { e.preventDefault(); engine.snap() }
        else if (key === 'r') { e.preventDefault(); engine.yawTarget = 0; engine.pitchTarget = 0; engine.zoomTarget = 1; kick() }
        else if (key === 'v') { e.preventDefault(); liveRef.current.toggleRender?.() }
      }
      if (key === ',' || key === '[') { e.preventDefault(); engine.yawTarget -= Math.PI / 8; kick() }
      if (key === '.' || key === ']') { e.preventDefault(); engine.yawTarget += Math.PI / 8; kick() }
      if (key === '=' || key === '+') { engine.zoomTarget = Math.max(ZOOM_MIN, engine.zoomTarget - 0.1); kick() }
      if (key === '-' || key === '_') { engine.zoomTarget = Math.min(ZOOM_MAX, engine.zoomTarget + 0.1); kick() }
      if ((key === 'e' || key === 'enter') && !e.repeat) { e.preventDefault(); interact() }
      if (key === 'escape' && engine.place?.kind === 'interior') { e.preventDefault(); liveRef.current.setPlace({ kind: 'campus' }) }
    }
    const onKeyUp = (e) => keys.delete(e.key.toLowerCase())
    const onBlur = () => keys.clear()
    host.addEventListener('keydown', onKeyDown)
    host.addEventListener('keyup', onKeyUp)
    host.addEventListener('blur', onBlur)

    // Drag (any button) to orbit the camera; a drag never counts as a click.
    let drag = null
    const onPointerDown = (e) => {
      drag = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId }
    }
    const onPointerMove = (e) => {
      if (!drag || e.pointerId !== drag.id || !e.buttons || liveRef.current.focusTabId) return
      const dx = e.clientX - drag.x
      const dy = e.clientY - drag.y
      if (!drag.moved && Math.hypot(dx, dy) < 5) return
      if (!drag.moved) { drag.moved = true; try { renderer.domElement.setPointerCapture(e.pointerId) } catch {} }
      drag.x = e.clientX
      drag.y = e.clientY
      engine.yawTarget -= dx * 0.006
      engine.pitchTarget = Math.min(PITCH_MAX, Math.max(PITCH_MIN, engine.pitchTarget - dy * 0.005))
      renderer.domElement.style.cursor = 'grabbing'
      kick()
    }
    const onPointerUp = (e) => {
      if (drag?.moved) {
        engine.suppressClick = true
        setTimeout(() => { engine.suppressClick = false }, 0)
      }
      drag = null
      renderer.domElement.style.cursor = ''
      try { renderer.domElement.releasePointerCapture(e.pointerId) } catch {}
    }
    const onContext = (e) => e.preventDefault()
    renderer.domElement.addEventListener('pointerdown', onPointerDown)
    renderer.domElement.addEventListener('pointermove', onPointerMove)
    renderer.domElement.addEventListener('pointerup', onPointerUp)
    renderer.domElement.addEventListener('pointercancel', onPointerUp)
    renderer.domElement.addEventListener('contextmenu', onContext)

    const raycaster = new Raycaster()
    const onClick = (e) => {
      host.focus()
      if (engine.suppressClick) return
      if (!engine.layout || !engine.world || liveRef.current.focusTabId) return
      const rect = renderer.domElement.getBoundingClientRect()
      raycaster.setFromCamera(new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera)
      const hit = raycaster.intersectObject(engine.world, true)[0]
      if (!hit) return
      const target = nearestInteractable({ x: hit.point.x, z: hit.point.z + 0.6 }, engine.layout, 2.2)
      if (target) interact(target)
      else { engine.goal = { x: hit.point.x, z: hit.point.z }; kick() } // click the floor to walk there
    }
    renderer.domElement.addEventListener('click', onClick)
    const onWheel = (e) => {
      if (liveRef.current.focusTabId) return
      e.preventDefault()
      engine.zoomTarget = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, engine.zoomTarget * (1 + Math.sign(e.deltaY) * 0.08)))
      kick()
    }
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false })
    const onLost = (e) => { e.preventDefault(); engine.lost = true }
    const onRestored = () => { engine.lost = false; engine.dirty = true; kick() }
    renderer.domElement.addEventListener('webglcontextlost', onLost)
    renderer.domElement.addEventListener('webglcontextrestored', onRestored)

    let last = performance.now()
    let lastDraw = 0
    let lastPaint = 0
    const tmp = new Vector3()
    const look = new Vector3()
    const projected = new Vector3()

    const placeOverlays = () => {
      const layer = overlayRef.current
      if (!layer) return
      const w = host.clientWidth
      const h = host.clientHeight
      for (const el of layer.children) {
        const anchor = engine.anchors.get(el.dataset.anchor)
        if (!anchor) { el.style.display = 'none'; continue }
        projected.copy(anchor).project(camera)
        const visible = projected.z < 1 && Math.abs(projected.x) < 1 && projected.y < 1.05 && projected.y > -1
        el.style.display = visible ? '' : 'none'
        if (visible) el.style.transform = `translate(-50%, -100%) translate(${((projected.x + 1) / 2) * w}px, ${((1 - projected.y) / 2) * h}px)`
      }
    }

    // Corner minimap: layout, agents by state, you, and your click-to-walk goal.
    const drawMap = (now, live) => {
      const cv = mapRef.current
      const lay = engine.layout
      if (!cv || !lay || !engine.mapOn || now - engine.mapAt < 90) return
      engine.mapAt = now
      const b = lay.room || lay.floor
      const ctx = cv.getContext('2d')
      const pad = 8
      const scale = Math.min((MAP_W - pad * 2) / (b.maxX - b.minX), (MAP_H - pad * 2) / (b.maxZ - b.minZ))
      const ox = (MAP_W - (b.maxX - b.minX) * scale) / 2 - b.minX * scale
      const oz = (MAP_H - (b.maxZ - b.minZ) * scale) / 2 - b.minZ * scale
      engine.mapXf = { scale, ox, oz }
      const X = x => x * scale + ox
      const Z = z => z * scale + oz
      ctx.clearRect(0, 0, MAP_W, MAP_H)
      ctx.fillStyle = 'rgba(255,255,255,0.06)'
      ctx.fillRect(X(b.minX), Z(b.minZ), (b.maxX - b.minX) * scale, (b.maxZ - b.minZ) * scale)
      if (lay.kind === 'campus') {
        for (const bd of lay.buildings) {
          const lit = bd.tabIds.some(id => ATTENTION.has(stateOf(id, live.states, live.limits, live.tabs)))
          ctx.fillStyle = lit ? 'rgba(255,203,107,0.85)' : 'rgba(185,156,255,0.5)'
          ctx.fillRect(X(bd.x - bd.w / 2), Z(bd.z - bd.d / 2), bd.w * scale, bd.d * scale)
        }
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.18)'
        ctx.beginPath(); ctx.arc(X(lay.meeting.x), Z(lay.meeting.z), lay.meeting.size * scale * 0.5, 0, Math.PI * 2); ctx.fill()
        for (const d of lay.desks) {
          ctx.fillStyle = d.tabId ? STATE_COLOR(stateOf(d.tabId, live.states, live.limits, live.tabs)) : 'rgba(255,255,255,0.25)'
          ctx.fillRect(X(d.x) - 4, Z(d.z) - 3, 8, 6)
        }
      }
      if (engine.goal) {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5
        ctx.beginPath(); ctx.arc(X(engine.goal.x), Z(engine.goal.z), 4, 0, Math.PI * 2); ctx.stroke()
      }
      ctx.fillStyle = accent
      ctx.beginPath(); ctx.arc(X(engine.pos.x), Z(engine.pos.z), 3.6, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke()
    }

    function frame(now) {
      // Also guard against a visibility event that has not been delivered yet.
      if (document.hidden || document.body.dataset.sleeping) return 250
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const layoutNow = engine.layout
      let busy = false
      if (layoutNow) {
        const live = liveRef.current
        // ── movement: eased velocity, keys or a click-to-walk goal ──
        let mx = 0
        let mz = 0
        let autoRun = false
        if (!live.focusTabId) {
          if (keys.has('w') || keys.has('arrowup')) mz -= 1
          if (keys.has('s') || keys.has('arrowdown')) mz += 1
          if (keys.has('a') || keys.has('arrowleft')) mx -= 1
          if (keys.has('d') || keys.has('arrowright')) mx += 1
        }
        if (mx || mz) {
          engine.goal = null
          ;[mx, mz] = spin(mx, mz, engine.yaw) // W always walks away from the camera
        }
        else if (engine.goal && !live.focusTabId) {
          const gx = engine.goal.x - engine.pos.x
          const gz = engine.goal.z - engine.pos.z
          const dist = Math.hypot(gx, gz)
          if (dist < 0.14) engine.goal = null
          else { mx = gx / dist; mz = gz / dist; autoRun = dist > 7 }
        }
        const input = Math.hypot(mx, mz)
        const top = keys.has('shift') || autoRun ? RUN : WALK
        const vel = engine.vel
        const ease = reduceMotion ? 1 : 1 - Math.exp(-dt * (input ? 11 : 15))
        vel.x += ((input ? (mx / input) * top : 0) - vel.x) * ease
        vel.z += ((input ? (mz / input) * top : 0) - vel.z) * ease
        const speed = Math.hypot(vel.x, vel.z)
        const moving = speed > 0.05
        if (moving) {
          const before = engine.pos
          engine.pos = moveWithCollisions(before, vel.x * dt, vel.z * dt, layoutNow.colliders)
          if (engine.goal && Math.hypot(engine.pos.x - before.x, engine.pos.z - before.z) < speed * dt * 0.15) engine.goal = null // blocked
          engine.facing = Math.atan2(vel.x, vel.z)
          engine.walkPhase += dt * (4 + speed * 1.2)
          engine.dirty = true
        }
        const p = player.userData.parts
        const gait = Math.min(1, speed / WALK)
        const swing = moving ? Math.sin(engine.walkPhase) * 0.6 * gait : 0
        p.legL.rotation.x = swing; p.legR.rotation.x = -swing
        p.armL.rotation.x = -swing; p.armR.rotation.x = swing
        // Idle life: a slow breath, and Q waves hello.
        const clock = now / 1000
        p.torso.scale.y = 1 + (moving ? 0 : Math.sin(clock * 2.1) * 0.025)
        p.armR.rotation.z = 0
        if (!moving && now - engine.wave < 1500 && !reduceMotion) {
          p.armR.rotation.x = 0
          p.armR.rotation.z = 2.5 + Math.sin(now / 85) * 0.35
          engine.dirty = true
          busy = true
        }
        player.position.set(engine.pos.x, moving && !reduceMotion ? Math.abs(Math.sin(engine.walkPhase)) * 0.05 * gait : 0, engine.pos.z)
        player.rotation.y += ((engine.facing - player.rotation.y + Math.PI * 3) % (Math.PI * 2) - Math.PI) * (reduceMotion ? 1 : 1 - Math.exp(-dt * 14))
        player.visible = !live.focusTabId

        // ── camera: follow, or fly into a monitor ──
        const campusCam = engine.place?.kind === 'campus'
        if (live.focusTabId && engine.camTarget) {
          tmp.copy(engine.camTarget.pos)
          look.copy(engine.camTarget.look)
        } else {
          if (campusCam) {
            tmp.set(engine.pos.x + vel.x * 0.25, 15, engine.pos.z + 15)
            look.set(engine.pos.x + vel.x * 0.25, 0.9, engine.pos.z - 7 + vel.z * 0.2)
          } else {
            // Frame the whole room: back off until its width fits the view.
            const room = layoutNow.room
            const fitW = Math.min(room.maxX - room.minX, 10.6) / 2 + 0.6
            const D = Math.min(24, Math.max(11, fitW / (0.384 * camera.aspect)))
            const lz = ((room.minZ + room.maxZ) / 2) * 0.7 + engine.pos.z * 0.3 - 0.5
            tmp.set(engine.pos.x * 0.25, D * 0.72, lz + D * 0.62)
            look.set(engine.pos.x * 0.25, 0.3, lz)
          }
        }
        // Orbit (drag / , .) and zoom (wheel / + -) around what the camera looks at.
        const camEase = reduceMotion ? 1 : 1 - Math.exp(-dt * 9)
        engine.zoom += (engine.zoomTarget - engine.zoom) * camEase
        engine.yaw += (engine.yawTarget - engine.yaw) * camEase
        engine.pitch += (engine.pitchTarget - engine.pitch) * camEase
        if (!live.focusTabId) {
          if (campusCam) {
            const [rx, rz] = spin(look.x - engine.pos.x, look.z - engine.pos.z, engine.yaw)
            const [cx, cz] = spin(tmp.x - engine.pos.x, tmp.z - engine.pos.z, engine.yaw)
            look.x = engine.pos.x + rx; look.z = engine.pos.z + rz
            tmp.x = engine.pos.x + cx; tmp.z = engine.pos.z + cz
          } else {
            const [cx, cz] = spin(tmp.x - look.x, tmp.z - look.z, engine.yaw)
            tmp.x = look.x + cx; tmp.z = look.z + cz
          }
          // Pitch: re-aim the offset's elevation, keeping its length and heading.
          const ox = tmp.x - look.x
          const oy = tmp.y - look.y
          const oz = tmp.z - look.z
          const flat = Math.hypot(ox, oz) || 1e-6
          const dist = Math.hypot(flat, oy) * engine.zoom
          const elev = Math.min(1.45, Math.max(0.18, Math.atan2(oy, flat) + engine.pitch))
          tmp.set(look.x + (ox / flat) * Math.cos(elev) * dist, look.y + Math.sin(elev) * dist, look.z + (oz / flat) * Math.cos(elev) * dist)
        }
        if (!engine.look) { engine.look = look.clone(); camera.position.copy(tmp) }
        const flying = camera.position.distanceTo(tmp) > 0.02 || engine.look.distanceTo(look) > 0.02
        camera.position.lerp(tmp, reduceMotion ? 1 : 1 - Math.exp(-dt * (live.focusTabId ? 4.5 : moving ? 6 : 7)))
        engine.look.lerp(look, reduceMotion ? 1 : 1 - Math.exp(-dt * 7))
        camera.lookAt(engine.look)
        if (flying) { engine.dirty = true; busy = true }

        // ── HD: shadows follow the focus; walls between you and the camera fade ──
        if (engine.hd) {
          const ext = engine.shadowExt || 20
          const texel = (ext * 2) / 2048
          const fx0 = Math.round(engine.look.x / texel) * texel
          const fz0 = Math.round(engine.look.z / texel) * texel
          sun.target.position.set(fx0, 0, fz0)
          sun.position.set(fx0 + 7, 16, fz0 + 9)
          for (const wall of engine.walls) {
            const want = wall.hides(camera.position) ? 0.14 : 1
            const m = wall.mesh.material
            if (Math.abs(m.opacity - want) > 0.01) {
              m.opacity += (want - m.opacity) * (reduceMotion ? 1 : 1 - Math.exp(-dt * 10))
              m.transparent = m.opacity < 0.99
              m.depthWrite = !m.transparent
              wall.mesh.castShadow = !m.transparent
              engine.dirty = true
              busy = true
            }
          }
        }

        // ── agents + windows reflect live state ──
        const t = now / 1000
        const meeting = engine.layout?.meeting
        const attendees = meeting ? engine.desks.filter(g => g.userData.desk.tabId && live.meetingSet.has(g.userData.desk.tabId)) : []
        for (const group of engine.desks) {
          const { desk, person, walkIn } = group.userData
          if (!desk.tabId || !person) continue
          // Zoomed into this monitor: the camera sits where their head is.
          person.visible = live.focusTabId !== desk.tabId
          const id = stateOf(desk.tabId, live.states, live.limits, live.tabs)
          // Meeting: walk from the desk to a spot around the table and back.
          const wantMeeting = !!meeting && live.meetingSet.has(desk.tabId)
          if (!walkIn && !group.userData.trip && wantMeeting !== !!group.userData.atMeeting) {
            const spot = wantMeeting ? meetingSeat(meeting, attendees.indexOf(group), attendees.length) : null
            const to = spot ? new Vector3(spot.x - desk.x, 0, spot.z - desk.z) : SEAT.clone()
            const trip = { start: now, from: person.position.clone(), to, toMeeting: wantMeeting, facing: spot ? spot.facing : Math.PI }
            group.userData.atMeeting = wantMeeting
            stand(person)
            if (reduceMotion) {
              person.position.copy(to)
              person.rotation.y = trip.facing
              if (!wantMeeting) sit(person)
            } else {
              group.userData.trip = trip
            }
            engine.dirty = true
          }
          const trip = group.userData.trip
          if (trip) {
            const k = Math.min(1, (now - trip.start) / TRIP_MS)
            const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2
            person.position.lerpVectors(trip.from, trip.to, e)
            person.rotation.y = Math.atan2(trip.to.x - trip.from.x, trip.to.z - trip.from.z)
            const parts = person.userData.parts
            const s = Math.sin(k * 26) * 0.6
            parts.legL.rotation.x = s; parts.legR.rotation.x = -s
            parts.armL.rotation.x = -s * 0.6; parts.armR.rotation.x = s * 0.6
            if (k >= 1) {
              group.userData.trip = null
              person.position.copy(trip.to)
              person.rotation.y = trip.facing
              if (trip.toMeeting) stand(person)
              else sit(person)
            }
            engine.dirty = true
            busy = true
            continue
          }
          if (walkIn) {
            const k = Math.min(1, (now - walkIn.start) / WALK_IN_MS)
            person.position.lerpVectors(walkIn.from, walkIn.to, k)
            person.rotation.y = Math.atan2(walkIn.to.x - walkIn.from.x, walkIn.to.z - walkIn.from.z)
            const parts = person.userData.parts
            const s = Math.sin(k * 30) * 0.6
            parts.legL.rotation.x = s; parts.legR.rotation.x = -s
            if (k >= 1) { group.userData.walkIn = null; person.position.copy(walkIn.to); person.rotation.y = Math.PI; sit(person) }
            engine.dirty = true
            busy = true
            continue
          }
          if (reduceMotion) {
            // No animation, but the pose still carries the state: a raised
            // hand is how this view says "needs you", motion or not.
            const parts = person.userData.parts
            const at = !!group.userData.atMeeting
            parts.armL.rotation.x = at ? 0 : -0.9
            parts.armR.rotation.x = at ? 0 : -0.9
            parts.armR.rotation.z = id === 'waiting' ? 2.6 : 0
            parts.head.rotation.x = id === 'limit' ? 0.5 : id === 'error' ? -0.2 : 0
            continue
          }
          if (group.userData.atMeeting) {
            // At the table: arms down, listening; a raised hand still means "needs you".
            const parts = person.userData.parts
            parts.armL.rotation.x = 0
            parts.armR.rotation.x = 0
            parts.armR.rotation.z = id === 'waiting' ? 2.6 : 0
            parts.head.rotation.x = Math.sin(t * 2 + desk.x) * 0.08
            continue
          }
          {
            const parts = person.userData.parts
            const typing = id === 'working'
            parts.armL.rotation.x = typing ? -1.1 + Math.sin(t * 18 + desk.x) * 0.25 : -0.9
            parts.armR.rotation.x = typing ? -1.1 + Math.cos(t * 18 + desk.z) * 0.25 : -0.9
            parts.armR.rotation.z = id === 'waiting' ? 2.6 : 0
            parts.head.rotation.x = id === 'limit' ? 0.5 : id === 'error' ? -0.2 : Math.sin(t * 1.3 + desk.x) * 0.05
            // Breathing: a slow chest swell, shallower while typing.
            parts.torso.scale.y = 1 + Math.sin(t * 2.1 + desk.x * 2) * (typing ? 0.012 : 0.03)
            if (!typing && id !== 'waiting') parts.head.rotation.y = Math.sin(t * 0.5 + desk.z) * 0.25
            else parts.head.rotation.y = 0
          }
        }
        for (const win of engine.windows) {
          const id = win.tabId ? stateOf(win.tabId, live.states, live.limits, live.tabs) : 'off'
          const color = id === 'off' ? '#2a2438' : id === 'idle' || id === 'done' ? '#3a3350' : STATE_COLOR(id)
          if (win.mesh.material.color.getHexString() !== color.slice(1)) { win.mesh.material.color.set(color); engine.dirty = true }
        }
        const table = engine.world?.userData.meetingTable
        if (table) {
          const glow = live.meetingSet.size > 0 ? table.userData.accent : '#2a2438'
          if (table.userData.inlay.material.color.getHexString() !== new Color(glow).getHexString()) {
            table.userData.inlay.material.color.set(glow)
            engine.dirty = true
          }
        }
        const statue = engine.world?.userData.statue
        if (statue && !reduceMotion) { statue.userData.orb.rotation.y = t; statue.userData.orb.position.y = 1.8 + Math.sin(t * 2) * 0.08 }

        // ── opening animations ──
        engine.animations = engine.animations.filter(anim => {
          const k = Math.min(1, (now - anim.start) / OPENING_MS)
          anim.step(reduceMotion ? 1 : 1 - Math.pow(1 - k, 3))
          engine.dirty = true
          busy = true
          return k < 1
        })

        // ── live monitors (~1 Hz) ──
        if ((engine.paintNow || now - lastPaint > 1000) && engine.place?.kind === 'interior') {
          lastPaint = now
          engine.paintNow = false
          for (const group of engine.desks) {
            const { desk, screen } = group.userData
            if (!screen) continue
            const tail = terminalTail(desk.tabId, 14)
            const id = stateOf(desk.tabId, live.states, live.limits, live.tabs)
            const paintKey = `${id}|${tail}`
            if (paintKey === group.userData.lastPaint) continue
            group.userData.lastPaint = paintKey
            const lines = tail.split('\n').map(l => l.replace(/\s+$/, ''))
            while (lines.length && !lines[lines.length - 1]) lines.pop()
            paintScreen(screen, { lines, color: STATE_COLOR(id), bg: '#07060c', title: desk.label, sleeping: !tail })
            engine.dirty = true
          }
        }

        // ── what's in reach ──
        const near = live.focusTabId ? null : nearestInteractable(engine.pos, layoutNow)
        if ((near?.id || null) !== (engine.nearest?.id || null)) {
          engine.nearest = near
          setHint(near ? { label: near.label, kind: near.kind } : null)
        }

        if (engine.fx && !reduceMotion) engine.fx.update(t, dt)
        drawMap(now, live)

        const fps = engine.fx && !reduceMotion ? FX_FPS : IDLE_FPS
        const ambient = !reduceMotion && now - lastDraw > 1000 / fps
        if (!engine.lost && (engine.dirty || moving || ambient)) {
          renderer.render(scene, camera)
          placeOverlays()
          lastDraw = now
          engine.dirty = false
        }
        busy = busy || moving
      }
      return busy || keys.size ? 0 : reduceMotion ? 250 : 1000 / (engine.fx ? FX_FPS : IDLE_FPS)
    }
    const unwatch = watchActivity(active => {
      if (active) {
        // The resumed frame should refresh monitors and use a fresh time base.
        last = performance.now()
        engine.dirty = true
        engine.paintNow = true
      } else keys.clear()
      loop.setActive(active)
    }, { requireFocus: false })
    host.focus()

    return () => {
      unwatch()
      loop.dispose()
      observer.disconnect()
      host.removeEventListener('keydown', onKeyDown)
      host.removeEventListener('keyup', onKeyUp)
      host.removeEventListener('blur', onBlur)
      renderer.domElement.removeEventListener('click', onClick)
      renderer.domElement.removeEventListener('wheel', onWheel)
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      renderer.domElement.removeEventListener('pointermove', onPointerMove)
      renderer.domElement.removeEventListener('pointerup', onPointerUp)
      renderer.domElement.removeEventListener('pointercancel', onPointerUp)
      renderer.domElement.removeEventListener('contextmenu', onContext)
      renderer.domElement.removeEventListener('webglcontextlost', onLost)
      renderer.domElement.removeEventListener('webglcontextrestored', onRestored)
      disposeTree(scene)
      renderer.dispose()
      // Release the GL context now rather than whenever GC gets to it;
      // re-entering the Office repeatedly otherwise piles up contexts.
      try { renderer.forceContextLoss() } catch {}
      renderer.domElement.remove()
      engineRef.current = null
    }
  }, [accent, reduceMotion, hd])

  // ── World: rebuilt when the place, its sessions or its theme change. ──
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    const samePlace = !!engine.place && engine.place.kind === (interior ? 'interior' : 'campus') && (!interior || engine.place.key === interior.key)
    const leaving = !samePlace && engine.place?.kind === 'interior' ? engine.place.key : null
    if (engine.world) { engine.scene.remove(engine.world); disposeTree(engine.world) }
    const world = new Group()
    const anchors = new Map()
    engine.desks = []
    engine.windows = []
    engine.animations = []
    engine.fx = null
    engine.walls = []
    const now = performance.now()

    if (interior) {
      const t = theme
      engine.scene.background = new Color(t.sky[0])
      engine.scene.fog = new Fog(t.fog, 18, 40)
      engine.hemi.color.set(lift(t.light, 0.1))
      engine.hemi.groundColor.set('#2a2030')
      const { room } = interior
      const w = room.maxX - room.minX
      const d = room.maxZ - room.minZ
      const ground = new Mesh(new PlaneGeometry(w, d), new MeshLambertMaterial({ map: (t.floor === 'tile' ? tileTexture : plankTexture)(lift(t.floorA, 0.08), lift(t.floorB, 0.08), w / 2, d / 2) }))
      ground.rotation.x = -Math.PI / 2
      world.add(ground)
      const rug = new Mesh(new PlaneGeometry(w - 2, 4.2), new MeshLambertMaterial({ map: rugTexture(t.rug, accent) }))
      rug.rotation.x = -Math.PI / 2
      rug.position.set(0, 0.006, interior.desks[0].z + 0.4)
      world.add(rug)
      const wall = new MeshLambertMaterial({ map: wallTexture(lift(t.wall, 0.12), w), flatShading: true })
      const trim = mat(t.trim === 'accent' ? accent : t.trim)
      // Each wall gets its own material so it can fade when the orbit camera
      // swings behind it.
      const backWall = box(w, WALL_H, WALL_T, wall.clone(), 0, WALL_H / 2, room.minZ - WALL_T / 2)
      const leftWall = box(WALL_T, WALL_H, d, wall.clone(), room.minX - WALL_T / 2, WALL_H / 2, 0)
      const rightWall = box(WALL_T, WALL_H, d, wall.clone(), room.maxX + WALL_T / 2, WALL_H / 2, 0)
      world.add(backWall, leftWall, rightWall)
      engine.walls = [
        { mesh: backWall, hides: c => c.z < room.minZ + 1 },
        { mesh: leftWall, hides: c => c.x < room.minX + 1 },
        { mesh: rightWall, hides: c => c.x > room.maxX - 1 }
      ]
      const side = (w - interior.doorW) / 2
      world.add(box(side, 0.6, WALL_T, wall, room.minX + side / 2, 0.3, room.maxZ))
      world.add(box(side, 0.6, WALL_T, wall, room.maxX - side / 2, 0.3, room.maxZ))
      // Door marked on the floor, not with a lintel that blocks the camera.
      const mat2 = new Mesh(new PlaneGeometry(interior.doorW, 0.6), new MeshLambertMaterial({ color: new Color(t.trim === 'accent' ? accent : t.trim).multiplyScalar(0.6) }))
      mat2.rotation.x = -Math.PI / 2
      mat2.position.set(0, 0.01, room.maxZ - 0.4)
      world.add(mat2)
      world.add(box(w, 0.04, 0.04, trim, 0, WALL_H, room.minZ - 0.02))
      // Back-wall window onto the theme's backdrop.
      const view = new Mesh(new PlaneGeometry(w * 0.5, 1.25), new MeshBasicMaterial({ map: backdropTexture(t) }))
      view.position.set(0, 1.45, room.minZ + 0.02)
      world.add(view)
      world.add(buildInteriorDecor({ room, meeting: interior.meeting, doorW: interior.doorW, theme: t, accent, label: interior.label }))

      const seen = engine.seenDesks.get(interior.key)
      const nextSeen = new Set()
      for (const desk of interior.desks) {
        const group = buildDesk({ desk, theme: t, accent })
        world.add(group)
        engine.desks.push(group)
        anchors.set(desk.tabId ? `desk:${desk.tabId}` : 'desk:hire', group.userData.anchors.label)
        if (!desk.tabId) continue
        nextSeen.add(desk.tabId)
        const agent = agentById(desk.agentId) || agentById('shell')
        const person = voxelPerson(agent?.color || '#8b9bb0', hashSeed(desk.tabId))
        const seat = new Vector3(0, 0.05, 0.72)
        group.add(person)
        group.userData.person = person
        // Someone hired while you're here walks in through the door.
        if (samePlace && seen && !seen.has(desk.tabId) && !reduceMotion) {
          const from = new Vector3(interior.door.x - desk.x, 0, interior.door.z - 0.6 - desk.z)
          stand(person)
          person.position.copy(from)
          group.userData.walkIn = { start: now, from, to: seat }
        } else {
          person.position.copy(seat)
          person.rotation.y = Math.PI
          sit(person)
        }
      }
      engine.seenDesks.set(interior.key, nextSeen)
      const table = buildMeetingTable(interior.meeting, t, accent)
      world.add(table)
      world.userData.meetingTable = table
      anchors.set('meeting', table.userData.anchors.label)
      const fx = buildParticles(t.fxIn, { minX: room.minX + 0.4, maxX: room.maxX - 0.4, minZ: room.minZ + 0.4, maxZ: room.maxZ - 0.4, top: WALL_H + 0.6 })
      if (fx) { world.add(fx.points); engine.fx = fx }
    } else {
      // Night Loft keeps the original dusk plaza; every other look re-skins
      // the sky, fog, ground, path, lamps and weather of the whole campus.
      const ct = campusTheme
      const classic = ct.id === 'loft'
      engine.scene.background = classic ? skyTexture() : skyTexture(ct)
      engine.scene.fog = new Fog(classic ? '#1a1230' : ct.fog, 34, 80)
      engine.hemi.color.set(classic ? '#c9d2ff' : lift(ct.light, 0.1))
      engine.hemi.groundColor.set(classic ? '#2a2030' : lift(ct.floorA, 0.05))
      const { floor } = campus
      const w = floor.maxX - floor.minX
      const d = floor.maxZ - floor.minZ
      const ground = new Mesh(new PlaneGeometry(w, d), new MeshLambertMaterial({ map: classic ? checkerTexture('#1d1a28', '#221e30', w / 2, d / 2) : checkerTexture(lift(ct.floorA, 0.06), lift(ct.floorB, 0.06), w / 2, d / 2) }))
      ground.rotation.x = -Math.PI / 2
      ground.position.set((floor.minX + floor.maxX) / 2, 0, (floor.minZ + floor.maxZ) / 2)
      world.add(ground)
      const path = new Mesh(new PlaneGeometry(3, d), new MeshLambertMaterial({ map: classic ? tileTexture('#2c2740', '#322c48', 1.5, d / 2) : tileTexture(lift(ct.floorB, 0.18), lift(ct.floorB, 0.26), 1.5, d / 2) }))
      path.rotation.x = -Math.PI / 2
      path.position.set(0, 0.004, (floor.minZ + floor.maxZ) / 2)
      world.add(path)

      const known = engine.knownBuildings
      const nextKnown = new Set()
      for (const building of campus.buildings) {
        const group = buildBuilding(building, officeTheme(themes[building.key]), accent)
        world.add(group)
        engine.windows.push(...group.userData.windows)
        anchors.set(`sign:${building.key}`, group.userData.anchors.sign)
        nextKnown.add(building.key)
        // A folder launched since the campus was last built: the office opens.
        if (known && !known.has(building.key)) {
          const ring = openingRing(building.door.x, building.door.z + 1, accent)
          world.add(ring)
          group.scale.y = 0.01
          engine.animations.push({
            start: now,
            step: k => {
              group.scale.y = Math.max(0.01, k)
              ring.scale.setScalar(1 + k * 5)
              ring.material.opacity = 0.9 * (1 - k)
            }
          })
        }
      }
      engine.knownBuildings = nextKnown
      const kiosk = buildKiosk(campus.kiosk, accent)
      const statue = buildStatue(campus.seducia, accent)
      const board = buildBoard(campus.board)
      world.add(kiosk, statue, board)
      world.userData.statue = statue
      anchors.set('kiosk', kiosk.userData.anchors.label)
      anchors.set('seducia', statue.userData.anchors.label)
      anchors.set('board', board.userData.anchors.label)
      const lampTheme = ct
      for (let z = floor.maxZ - 3; z > campus.seducia.z - 14; z -= 6) {
        world.add(buildLampPost(-2.2, z, lampTheme), buildLampPost(2.2, z, lampTheme))
      }
      world.add(buildBench(-3.4, campus.seducia.z + 3.5, accent), buildBench(3.4, campus.seducia.z + 3.5, accent))
      world.add(buildFlowers(-3.2, campus.seducia.z - 3.4, accent), buildFlowers(3.2, campus.seducia.z - 3.4, accent))
      for (const [x, z] of [[floor.minX + 3, floor.maxZ - 3], [floor.maxX - 3, floor.maxZ - 3], [floor.minX + 3, campus.seducia.z], [floor.maxX - 3, campus.seducia.z]]) {
        world.add(buildTree(x, z))
      }
      const fx = buildParticles(ct.fx, { minX: floor.minX, maxX: floor.maxX, minZ: floor.minZ, maxZ: floor.maxZ, top: 14 })
      if (fx) { world.add(fx.points); engine.fx = fx }
    }

    if (engine.hd) {
      // Real shadows: solid shaded meshes cast and receive; flat planes
      // (floors, rugs, screens) only receive; glows and particles do neither.
      world.traverse(o => {
        if (!o.isMesh || !o.material?.isMeshLambertMaterial) return
        o.receiveShadow = true
        o.castShadow = o.geometry?.type !== 'PlaneGeometry'
      })
      const span = interior
        ? Math.max(interior.room.maxX - interior.room.minX, interior.room.maxZ - interior.room.minZ) / 2 + 3
        : 26
      const sc = engine.sun.shadow.camera
      sc.left = sc.bottom = -span
      sc.right = sc.top = span
      sc.updateProjectionMatrix()
      engine.shadowExt = span
    }
    engine.scene.add(world)
    engine.world = world
    engine.anchors = anchors
    engine.layout = layout
    if (!samePlace) {
      // Entering: start inside the door. Leaving: step out of that building.
      const building = leaving ? campus.buildings.find(b => b.key === leaving) : null
      engine.pos = building ? { x: building.door.x, z: building.door.z + 1.6 } : { ...layout.spawn }
      engine.facing = building ? 0 : Math.PI
      engine.camTarget = null
      engine.look = null
    } else {
      engine.pos = moveWithCollisions(engine.pos, 0, 0, layout.colliders)
    }
    engine.place = interior ? { kind: 'interior', key: interior.key } : { kind: 'campus' }
    // Fresh monitors are blank canvases: paint them on the next frame rather
    // than up to a second later.
    engine.paintNow = true
    engine.dirty = true
    engine.kick?.()
  }, [layout, interior, campus, theme, campusTheme, themes, accent, reduceMotion, hd])  

  // Fly into a monitor when App focuses one; back out when it clears.
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    if (focusTabId) {
      const group = engine.desks.find(g => g.userData.desk.tabId === focusTabId)
      if (group) {
        const m = group.userData.anchors.monitor
        engine.camTarget = { pos: new Vector3(m.x, m.y + 0.05, m.z + 1.05), look: m.clone() }
      }
    } else {
      engine.camTarget = null
      hostRef.current?.focus()
    }
    engine.dirty = true
    engine.kick?.()
  }, [focusTabId])

  // Tokens for this office's Claude desks, from the shared Thread feed.
  const officeTabs = useMemo(() => (officeKey ? tabs.filter(t => workspaceKey(t) === officeKey) : []), [tabs, officeKey])
  const bridged = useMemo(() => officeTabs.filter(t => threadCentered(t)), [officeTabs])
  const awardRef = useRef(awardTokens)
  awardRef.current = awardTokens
  useEffect(() => {
    const unsubs = bridged.map(tab => subscribeThreadFeed(tab.id, snapshot => {
      const items = Array.isArray(snapshot?.state?.items) ? snapshot.state.items : []
      const totals = transcriptTokens(items)
      const peek = deskPeek({ items })
      const reply = peek?.source === 'thread' ? peek.text : ''
      setReplies(prev => (prev[tab.id] === reply ? prev : { ...prev, [tab.id]: reply }))
      setTokens(prev => (prev[tab.id]?.total === totals.total && prev[tab.id]?.context === totals.context ? prev : { ...prev, [tab.id]: totals }))
      if (totals.output) awardRef.current?.(tab, totals.output)
    }))
    return () => unsubs.forEach(u => u())
  }, [bridged])

  // Chime when an agent raises its hand (starts waiting on you). Scoped to
  // the office you're in; skipped when the app-wide attention chime is on so
  // one event never rings twice.
  const handsRef = useRef(null)
  const handsScopeRef = useRef(null)
  useEffect(() => {
    const scope = interior ? officeTabs : tabs
    const raised = new Set(scope.filter(t => officeState(t, states, limits) === 'waiting').map(t => t.id))
    const prev = handsRef.current
    handsRef.current = raised
    // Walking between campus and an office changes who is in earshot; hands
    // that were already up elsewhere aren't new, so re-baseline silently.
    const scopeKey = interior?.key || 'campus'
    const moved = handsScopeRef.current !== scopeKey
    handsScopeRef.current = scopeKey
    if (!prev || moved || !sound || globalChime) return
    for (const id of raised) if (!prev.has(id)) { playChime(); break }
  }, [states, limits, tabs, officeTabs, interior, sound, globalChime])
  const toggleSound = () => setSound(prev => {
    const next = !prev
    try { localStorage.setItem(SOUND_KEY, next ? 'on' : 'off') } catch {}
    return next
  })

  // Each office has its own look; the campus has one too (Night Loft by default).
  const themeKey = officeKey || CAMPUS_THEME_KEY
  const setOfficeTheme = useCallback((id) => {
    setThemes(prev => saveOfficeTheme(prev, themeKey, id))
  }, [themeKey])
  const cycleTheme = () => {
    const at = OFFICE_THEMES.findIndex(t => t.id === activeTheme.id)
    const next = OFFICE_THEMES[(at + 1) % OFFICE_THEMES.length]
    setOfficeTheme(next.id)
    setToast({ text: next.label, at: Date.now() })
  }
  const toggleMap = () => setMapOn(prev => {
    const next = !prev
    try { localStorage.setItem(MAP_KEY, next ? 'on' : 'off') } catch {}
    return next
  })
  liveRef.current.cycleTheme = cycleTheme
  liveRef.current.toggleMap = toggleMap
  const toggleRender = () => setRenderMode(prev => {
    const next = prev === 'hd' ? 'pixel' : 'hd'
    try { localStorage.setItem(RENDER_KEY, next) } catch {}
    setToast({ text: next === 'hd' ? 'Full 3D · shadows on' : 'Retro pixel mode', at: Date.now() })
    return next
  })
  liveRef.current.toggleRender = toggleRender
  useEffect(() => {
    if (!toast) return undefined
    const id = setTimeout(() => setToast(null), 1800)
    return () => clearTimeout(id)
  }, [toast])
  const walkToMap = (e) => {
    const engine = engineRef.current
    const xf = engine?.mapXf
    if (!xf) return
    const rect = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - rect.left) / rect.width) * MAP_W
    const pz = ((e.clientY - rect.top) / rect.height) * MAP_H
    engine.goal = { x: (px - xf.ox) / xf.scale, z: (pz - xf.oz) / xf.scale }
    engine.kick?.()
    hostRef.current?.focus()
  }
  const needYou = () => engineRef.current?.gotoNext?.()

  const totals = useMemo(() => officeHeadcount(tabs, states, limits), [tabs, states, limits])
  const officeCounts = useMemo(() => officeHeadcount(officeTabs, states, limits), [officeTabs, states, limits])
  const officeLevel = levelFor(officeKey ? ledger.offices?.[officeKey] : Object.values(ledger.offices || {}).reduce((a, b) => a + b, 0))
  const focusTab = focusTabId ? tabs.find(t => t.id === focusTabId) : null

  // Hover card: refresh the terminal line while it's open (the registry is
  // read directly, so this costs nothing when no card is showing).
  const [peekTick, setPeekTick] = useState(0)
  usePolling(() => setPeekTick(n => n + 1), 1000, !!peekId)
  const peek = useMemo(
    () => (peekId ? deskPeek({ items: replies[peekId] ? [{ type: 'assistant', text: replies[peekId] }] : null, tail: terminalTail(peekId, 12) }) : null),
    // peekTick is not read in the body: it is the trigger that re-reads the terminal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [peekId, replies, peekTick]
  )

  if (failed) {
    return (
      <div className="office-fallback">
        <strong>The office needs WebGL.</strong>
        <span>Your GPU or power settings blocked it. Every agent is still in the sidebar and in Agents.</span>
      </div>
    )
  }

  return (
    <div className={`office${focusTabId ? ' is-focused' : ''}`}>
      <div ref={hostRef} className="office-host" tabIndex={0} aria-label="Sush Office. Move with W A S D or the arrow keys, press E to interact." />

      <div ref={overlayRef} className="office-labels">
        {!interior && campus.buildings.map(b => {
          const counts = officeHeadcount(tabs.filter(t => b.tabIds.includes(t.id)), states, limits)
          const lvl = levelFor(ledger.offices?.[b.key])
          return (
            <div
              key={`sign:${b.key}`}
              data-anchor={`sign:${b.key}`}
              className="office-sign is-clickable"
              role="button"
              tabIndex={-1}
              title={`Enter ${b.label}`}
              onClick={() => setPlace({ kind: 'interior', key: b.key })}
            >
              <div className="office-sign-head">
                <strong>{b.label}</strong>
                <span className="office-level" title={`${Math.round(lvl.xp)} XP`}>Lv {lvl.level}</span>
              </div>
              <div className="office-sign-crew">
                {counts.providers.map(p => (
                  <span key={p.agentId} title={agentById(p.agentId)?.label}><ProviderLogo provider={p.agentId} size={13} />×{p.count}</span>
                ))}
              </div>
              <div className="office-sign-states">
                {counts.working > 0 && <em className="is-working">{counts.working} working</em>}
                {counts.waiting > 0 && <em className="is-waiting">{counts.waiting} need you</em>}
                {counts.limit > 0 && <em className="is-limit">{counts.limit} at limit</em>}
                {counts.error > 0 && <em className="is-limit">{counts.error} exited</em>}
                {counts.idle > 0 && <em>{counts.idle} idle</em>}
              </div>
            </div>
          )
        })}
        {!interior && <div data-anchor="kiosk" className="office-tag is-accent is-clickable" role="button" tabIndex={-1} onClick={() => onNewOffice?.()}>+ New office</div>}
        {!interior && <div data-anchor="seducia" className="office-tag is-accent">Seducia</div>}
        {!interior && <div data-anchor="board" className="office-tag">Agents board</div>}
        {interior && (
          <div
            data-anchor="meeting"
            className={`office-tag is-clickable${meetingOn ? ' is-accent' : ''}`}
            role="button"
            tabIndex={-1}
            onClick={() => onMeeting?.(interior, !meetingOn)}
          >
            {meetingOn ? `Meeting · ${meetingSet.size} at the table` : 'Meeting table'}
          </div>
        )}
        {interior && interior.desks.map(desk => {
          if (!desk.tabId) return <div key="hire" data-anchor="desk:hire" className="office-tag is-accent is-dashed is-clickable" role="button" tabIndex={-1} onClick={() => setHireOpen(true)}>+ Hire an agent</div>
          const id = stateOf(desk.tabId, states, limits, tabs)
          const tab = tabs.find(t => t.id === desk.tabId)
          const lvl = levelFor(ledger.agents?.[threadKey(tab || { id: desk.tabId })]?.xp)
          const tk = tokens[desk.tabId]
          return (
            <div
              key={desk.tabId}
              data-anchor={`desk:${desk.tabId}`}
              className={`office-desk-tag is-clickable is-${id}`}
              role="button"
              tabIndex={-1}
              title={`Open ${desk.label}'s screen`}
              onClick={() => onFocusMonitor?.(desk.tabId)}
              onMouseEnter={() => setPeekId(desk.tabId)}
              onMouseLeave={() => setPeekId(prev => (prev === desk.tabId ? null : prev))}
            >
              <ProviderLogo provider={desk.agentId} size={12} />
              <span className="office-desk-name">{desk.label}</span>
              <span className="office-level">Lv {lvl.level}</span>
              {tk?.total ? <span className="office-desk-tokens" title={`${tk.total.toLocaleString()} tokens used · ${tk.context?.toLocaleString() || '—'} in context`}>{formatTokens(tk.total)}</span> : null}
              {(id === 'waiting' || id === 'limit' || id === 'error') && <i className="office-desk-alert">!</i>}
              {peekId === desk.tabId && (
                <div className="office-peek" role="tooltip">
                  <div className="office-peek-head">
                    <span className={`office-peek-state is-${id}`}>{id === 'limit' ? 'At limit' : STATES[id]?.label || id}</span>
                    <span>{peek?.source === 'thread' ? 'Last reply' : 'Terminal'}</span>
                  </div>
                  <p>{peek?.text || 'Nothing on screen yet.'}</p>
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="office-hud">
        {interior ? (
          <>
            <button className="office-chip is-button" onClick={() => setPlace({ kind: 'campus' })} title="Back to campus (Esc)">
              <Icon name="arrowLeft" size={12} /> Campus
            </button>
            <span className="office-chip is-title">{interior.label}</span>
            <span className="office-chip">
              {officeCounts.providers.map(p => (
                <span key={p.agentId} className="office-crew"><ProviderLogo provider={p.agentId} size={12} />{p.count}</span>
              ))}
              {!officeCounts.total && 'No agents yet'}
            </span>
            {officeCounts.working > 0 && <span className="office-chip is-working">{officeCounts.working} working</span>}
            {officeCounts.waiting > 0 && <button className="office-chip is-waiting is-button" onClick={needYou} title="Walk to the next agent that needs you (N)">{officeCounts.waiting} need you</button>}
            {officeCounts.error > 0 && <span className="office-chip is-limit">{officeCounts.error} exited</span>}
            {interior.overflow > 0 && (
              <button className="office-chip is-button" onClick={() => onAgents?.()} title="This office seats 15. The rest are listed in Agents.">
                +{interior.overflow} more in Agents
              </button>
            )}
            {meetingOn && (
              <span className="office-chip is-meeting">
                Meeting · {meetingSet.size}
                <button onClick={() => onMeetingType?.()} title="Type once, every attendee receives it">Type to all</button>
                <button onClick={() => onMeeting?.(interior, false)}>End</button>
              </span>
            )}
          </>
        ) : (
          <>
            <span className="office-chip is-title">Campus</span>
            <span className="office-chip">{campus.buildings.length} office{campus.buildings.length === 1 ? '' : 's'}</span>
            <span className="office-chip">
              {totals.providers.map(p => (
                <span key={p.agentId} className="office-crew"><ProviderLogo provider={p.agentId} size={12} />{p.count}</span>
              ))}
              {!totals.total && 'No agents yet'}
            </span>
            {totals.working > 0 && <span className="office-chip is-working">{totals.working} working</span>}
            {totals.waiting > 0 && <button className="office-chip is-waiting is-button" onClick={needYou} title="Walk to the next office with an agent that needs you (N)">{totals.waiting} need you</button>}
            {totals.error > 0 && <span className="office-chip is-limit">{totals.error} exited</span>}
          </>
        )}
        <label className="office-chip is-button office-theme" title={interior ? 'Look of this office (T cycles)' : 'Look of the campus (T cycles)'}>
          <Icon name="palette" size={12} />
          <select value={activeTheme.id} onChange={e => setOfficeTheme(e.target.value)} aria-label={interior ? 'Office theme' : 'Campus theme'}>
            {OFFICE_THEMES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <button className={`office-chip is-button office-mode${hd ? ' is-on' : ''}`} onClick={toggleRender} aria-pressed={hd} title={hd ? 'Full 3D with shadows — switch to retro pixels (V)' : 'Retro pixels — switch to full 3D (V)'}>
          {hd ? '3D' : 'Pixel'}
        </button>
        <button className={`office-chip is-button${mapOn ? '' : ' is-muted'}`} onClick={toggleMap} aria-pressed={mapOn} title="Minimap (M)">
          <Icon name="compass" size={12} />
        </button>
        <button className="office-chip is-button" onClick={() => engineRef.current?.snap?.()} title="Save a snapshot (P)">
          <Icon name="download" size={12} />
        </button>
        <button
          className={`office-chip is-button${sound ? '' : ' is-muted'}`}
          onClick={toggleSound}
          title={globalChime ? 'The app-wide attention chime is on (Settings), so the Office stays quiet to avoid ringing twice' : sound ? 'Chime when an agent raises its hand' : 'Office chime off'}
          aria-pressed={sound}
        >
          <Icon name={sound ? 'bell' : 'bellOff'} size={12} />
        </button>
        <span className="office-chip office-xp" title={`${Math.round(officeLevel.xp)} XP · next level at ${officeLevel.nextXp}`}>
          Lv {officeLevel.level}
          <i><b style={{ width: `${Math.round(officeLevel.progress * 100)}%` }} /></i>
        </span>
      </div>
      <div className={`office-keys${(hint && !focusTabId) || focusTabId ? ' is-hidden' : ''}`}>WASD / click to walk · drag to orbit · wheel zoom · R reset view · Shift run · E use · Q wave · N next · T look · M map · P snap{interior ? ' · Esc campus' : ''}</div>

      {mapOn && !focusTabId && (
        <canvas ref={mapRef} className="office-map" width={MAP_W} height={MAP_H} onClick={walkToMap} title="Click to walk there" aria-label="Minimap. Click to walk to a spot." />
      )}
      {toast && !focusTabId && <div key={toast.at} className="office-toast" role="status">{toast.text}</div>}

      {hint && !focusTabId && (
        <div className={`office-hint is-${hint.kind}`}>
          <kbd>E</kbd> {hint.kind === 'session' ? `Open ${hint.label}'s screen` : hint.kind === 'meeting' && meetingOn ? 'End the meeting' : hint.label}
        </div>
      )}

      {hireOpen && interior && (
        <HirePanel
          office={interior}
          onClose={() => { setHireOpen(false); hostRef.current?.focus() }}
          onHire={(spec) => { setHireOpen(false); onHire?.({ ...spec, cwd: interior.cwd, groupId: interior.groupId }); hostRef.current?.focus() }}
        />
      )}

      {focusTab && (
        <>
          <button className="office-monitor-scrim" aria-label="Back to the office" onClick={() => onExitMonitor?.()} />
          <div className="office-monitor-bar">
            <span><ProviderLogo provider={focusTab.agentId} size={13} /> {focusTab.label}</span>
            <button onClick={() => onEnterTerminal?.(focusTab.id)}><Icon name="maximize" size={12} /> Enter terminal</button>
            <button onClick={() => onExitMonitor?.()}><Icon name="arrowLeft" size={12} /> Back to office</button>
          </div>
        </>
      )}
    </div>
  )
}

function HirePanel({ office, onClose, onHire }) {
  const [agentId, setAgentId] = useState('claude')
  const [model, setModel] = useState('')
  const [count, setCount] = useState(1)
  const models = useMemo(() => pickerRows({ section: agentId }), [agentId])
  useEffect(() => { setModel('') }, [agentId])
  const panelRef = useRef(null)
  useEffect(() => { panelRef.current?.querySelector('button.is-on')?.focus() }, [])
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
  }
  return (
    <div ref={panelRef} className="office-hire" role="dialog" aria-modal="true" aria-label={`Hire an agent for ${office.label}`} onKeyDown={onKeyDown}>
      <header>
        <strong>Hire for {office.label}</strong>
        <button onClick={onClose} aria-label="Close"><Icon name="x" size={13} /></button>
      </header>
      <div className="office-hire-providers">
        {PICKER_PROVIDERS.map(id => (
          <button key={id} className={id === agentId ? 'is-on' : undefined} onClick={() => setAgentId(id)} title={agentById(id)?.label}>
            <ProviderLogo provider={id} size={20} />
            <span>{agentById(id)?.label}</span>
          </button>
        ))}
      </div>
      <label className="office-hire-row">
        <span>Model</span>
        <select value={model} onChange={e => setModel(e.target.value)}>
          {models.map(m => <option key={m.key} value={m.value || ''}>{m.label}</option>)}
        </select>
      </label>
      <div className="office-hire-row">
        <span>How many</span>
        <div className="office-hire-count">
          <button onClick={() => setCount(c => Math.max(1, c - 1))} aria-label="Fewer">−</button>
          <strong>{count}</strong>
          <button onClick={() => setCount(c => Math.min(4, c + 1))} aria-label="More">+</button>
        </div>
      </div>
      <button className="office-hire-go" onClick={() => onHire({ agentId, model: model || null, count })}>
        Hire {count} {agentById(agentId)?.label}{count > 1 ? 's' : ''}
      </button>
      <small>They start in this office's folder and walk in to their desks.</small>
    </div>
  )
}
