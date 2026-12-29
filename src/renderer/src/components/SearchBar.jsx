import React, { useState } from 'react'
import { findShortcut } from '../lib/findShortcut'

export default function SearchBar({ onSearch, onSearchPrev, onClear, onClose, accent }) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState({ caseSensitive: false, wholeWord: false })
  const [missing, setMissing] = useState(false)

  const find = (value, settings, backwards = false) => {
    if (!value) return
    const search = backwards ? onSearchPrev : onSearch
    setMissing(search(value, settings) === false)
  }

  const handleKey = (e) => {
    const action = findShortcut(e, e.target.tagName === 'INPUT')
    if (!action) return
    e.preventDefault()
    e.stopPropagation()
    if (action === 'close') onClose()
    else find(query, options, action === 'previous')
  }

  const handleChange = (e) => {
    const value = e.target.value
    setQuery(value)
    if (value) find(value, { ...options, incremental: true })
    else {
      setMissing(false)
      onClear()
    }
  }

  const toggle = (key) => {
    const next = { ...options, [key]: !options[key] }
    setOptions(next)
    find(query, { ...next, incremental: true })
  }

  return (
    <div onKeyDown={handleKey}
      style={{
        position: 'absolute', top: 8, right: 12, zIndex: 100, maxWidth: 'calc(100% - 24px)', boxSizing: 'border-box',
        display: 'flex', alignItems: 'center', gap: 4,
        background: '#1a1a1a', border: `1px solid ${accent}55`,
        borderRadius: 6, padding: '4px 6px',
        boxShadow: '0 4px 16px #0006'
      }}
    >
      <input
        autoFocus
        aria-label="Find in terminal"
        value={query}
        onChange={handleChange}
        placeholder="Search..."
        style={{
          background: 'none', border: 'none', outline: 'none',
          color: '#eee', fontSize: 13, width: 150, minWidth: 40
        }}
      />
      <span role="status" style={{ color: '#ff9999', fontSize: 12, whiteSpace: 'nowrap' }}>
        {missing && 'No match'}
      </span>
      {[
        ['caseSensitive', 'Aa', 'Match case'],
        ['wholeWord', 'ab', 'Match whole word']
      ].map(([key, label, title]) => (
        <button key={key} title={title} aria-label={title} aria-pressed={options[key]}
          onClick={() => toggle(key)}
          style={{
            background: options[key] ? accent + '33' : 'none', color: options[key] ? accent : '#ccc',
            border: '1px solid ' + (options[key] ? accent : 'transparent'), borderRadius: 4,
            textDecoration: key === 'wholeWord' ? 'underline' : 'none', cursor: 'pointer'
          }}>
          {label}
        </button>
      ))}
      {['↑', '↓'].map((arrow, i) => (
        <button key={arrow} disabled={!query} onClick={() => find(query, options, i === 0)}
          aria-label={i === 0 ? 'Previous match' : 'Next match'}
          style={{ background: 'none', border: 'none', color: accent, cursor: 'pointer', fontSize: 14, padding: '0 2px' }}>
          {arrow}
        </button>
      ))}
      <button aria-label="Close search" onClick={onClose}
        style={{ background: 'none', border: 'none', color: '#666', cursor: 'pointer', fontSize: 16, padding: '0 2px', marginLeft: 2 }}>
        ×
      </button>
    </div>
  )
}
