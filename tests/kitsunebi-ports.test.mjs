import { describe, expect, it } from 'vitest'
import { parseLsof, parseNetstat, parseSs, splitHostPort, uniquePorts } from '../src/kitsunebi/ports.js'

describe('kitsunebi ports', () => {
  it('splits addresses of every shape', () => {
    expect(splitHostPort('127.0.0.1:8080')).toEqual(['127.0.0.1', '8080'])
    expect(splitHostPort('[::1]:5173')).toEqual(['::1', '5173'])
    expect(splitHostPort('*:3000')).toEqual(['*', '3000'])
    expect(splitHostPort('[fe80::1%eth0]:22')).toEqual(['fe80::1', '22'])
    expect(splitHostPort('0.0.0.0:*')).toBeNull()
    expect(splitHostPort('nonsense')).toBeNull()
  })

  it('reads ss', () => {
    const text = [
      'LISTEN 0      4096       127.0.0.1:631        0.0.0.0:*    users:(("cupsd",pid=812,fd=7))',
      'LISTEN 0      511                *:5173             *:*    users:(("node",pid=4242,fd=23))',
      'LISTEN 0      128          0.0.0.0:22         0.0.0.0:*'
    ].join('\n')
    expect(parseSs(text)).toEqual([
      { port: '631', address: '127.0.0.1', pid: 812, process: 'cupsd', protocol: 'tcp' },
      { port: '5173', address: '*', pid: 4242, process: 'node', protocol: 'tcp' },
      { port: '22', address: '0.0.0.0', pid: null, process: '', protocol: 'tcp' }
    ])
  })

  it('reads lsof field output', () => {
    const text = 'p371\ncnode\nf23\nn127.0.0.1:3000\nn[::1]:3000\np99\ncpostgres\nn*:5432\n'
    expect(parseLsof(text)).toEqual([
      { port: '3000', address: '127.0.0.1', pid: 371, process: 'node', protocol: 'tcp' },
      { port: '3000', address: '::1', pid: 371, process: 'node', protocol: 'tcp' },
      { port: '5432', address: '*', pid: 99, process: 'postgres', protocol: 'tcp' }
    ])
  })

  it('reads netstat with tasklist names', () => {
    const netstat = [
      'Active Connections',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1044',
      '  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     8000',
      '  TCP    [::]:445               [::]:0                 LISTENING       4'
    ].join('\r\n')
    const tasklist = '"svchost.exe","1044","Services","0","12,345 K"\r\n"System","4","Services","0","100 K"'
    expect(parseNetstat(netstat, tasklist)).toEqual([
      { port: '135', address: '0.0.0.0', pid: 1044, process: 'svchost.exe', protocol: 'tcp' },
      { port: '445', address: '::', pid: 4, process: 'System', protocol: 'tcp' }
    ])
  })

  it('keeps one row per port, sorted', () => {
    const rows = [{ port: '3000' }, { port: '22' }, { port: '3000' }, { port: '' }]
    expect(uniquePorts(rows).map(r => r.port)).toEqual(['22', '3000'])
  })
})
