import { describe, expect, it } from 'vitest'
import { cmdShimUnsafeArg, mcpAddArgs, mcpRemoveArgs, parseClaudeMcp, parseCodexMcp } from '../src/main/mcp-config.js'
import { parseServerTarget } from '../src/renderer/src/components/settings/ToolsSection.jsx'

describe('MCP config', () => {
  it('reads Claude user-scope servers', () => {
    const text = JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'gh'], env: { TOKEN: 'x' } }, docs: { type: 'http', url: 'https://d.example/mcp' } } })
    expect(parseClaudeMcp(text)).toEqual([
      { name: 'github', transport: 'stdio', command: 'npx', args: ['-y', 'gh'], url: null, envKeys: ['TOKEN'] },
      { name: 'docs', transport: 'http', command: null, args: [], url: 'https://d.example/mcp', envKeys: [] }
    ])
    expect(parseClaudeMcp('not json')).toEqual([])
  })

  it('reads Codex mcp_servers tables without reading secret values', () => {
    const toml = [
      'model = "gpt"',
      '[mcp_servers.github]',
      'command = "npx"',
      'args = ["-y", "@mcp/github"] # comment',
      '[mcp_servers.github.env]',
      'GITHUB_TOKEN = "secret"',
      '[mcp_servers."docs"]',
      'url = "https://d.example/mcp"',
      '[profiles.x]',
      'command = "nope"'
    ].join('\n')
    expect(parseCodexMcp(toml)).toEqual([
      { name: 'github', transport: 'stdio', command: 'npx', args: ['-y', '@mcp/github'], url: null, envKeys: ['GITHUB_TOKEN'] },
      { name: 'docs', transport: 'http', command: null, args: [], url: 'https://d.example/mcp', envKeys: [] }
    ])
  })

  it('builds the CLI argv and refuses bad names', () => {
    expect(mcpAddArgs('claude', { name: 'gh', command: 'npx', args: ['-y', 'gh'] })).toEqual(['mcp', 'add', '-s', 'user', 'gh', '--', 'npx', '-y', 'gh'])
    expect(mcpAddArgs('codex', { name: 'gh', command: 'npx' })).toEqual(['mcp', 'add', 'gh', '--', 'npx'])
    expect(mcpAddArgs('claude', { name: 'docs', url: 'https://d.example' })).toEqual(['mcp', 'add', '-s', 'user', '--transport', 'http', 'docs', 'https://d.example'])
    expect(mcpAddArgs('claude', { name: 'bad name', command: 'x' })).toBeNull()
    expect(mcpAddArgs('claude', { name: '--scope', command: 'x' })).toBeNull()
    expect(mcpAddArgs('claude', { name: 'x', url: 'file:///etc' })).toBeNull()
    expect(mcpRemoveArgs('codex', 'gh')).toEqual(['mcp', 'remove', 'gh'])
  })

  it('splits a typed server into command and args', () => {
    expect(parseServerTarget('npx -y "@a/b c" --x')).toEqual({ command: 'npx', args: ['-y', '@a/b c', '--x'] })
    expect(parseServerTarget(' https://x.dev/mcp ')).toEqual({ url: 'https://x.dev/mcp' })
  })
})

describe('Windows cmd.exe shims', () => {
  it('flags arguments cmd.exe would read as its own syntax', () => {
    expect(cmdShimUnsafeArg(mcpAddArgs('codex', { name: 'docs', url: 'https://x.test/mcp?a=1&b=2' }))).toBe('https://x.test/mcp?a=1&b=2')
    expect(cmdShimUnsafeArg(['mcp', 'add', 'x', '--', 'node', 'server.js', '--key=%SECRET%'])).toBe('--key=%SECRET%')
    expect(cmdShimUnsafeArg(['mcp', 'add', 'x', '--', 'tool', 'a|b'])).toBe('a|b')
  })
  it('passes ordinary commands, paths and URLs', () => {
    expect(cmdShimUnsafeArg(mcpAddArgs('claude', { name: 'github', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] }))).toBeNull()
    expect(cmdShimUnsafeArg(mcpAddArgs('codex', { name: 'docs', url: 'https://x.test/mcp' }))).toBeNull()
    expect(cmdShimUnsafeArg(['mcp', 'add', 'fs', '--', 'C:\\Tools\\mcp.exe', 'C:\\Users\\me\\Projects'])).toBeNull()
  })
})
