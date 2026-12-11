import { describe, expect, it } from 'vitest'
import { encodeWav } from '../src/renderer/src/lib/dictation.js'

const u32 = (b, o) => new DataView(b.buffer).getUint32(o, true)
const u16 = (b, o) => new DataView(b.buffer).getUint16(o, true)
const i16 = (b, o) => new DataView(b.buffer).getInt16(o, true)
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n))

describe('encodeWav', () => {
  it('writes a 16 kHz mono PCM header', () => {
    const wav = encodeWav([new Float32Array(48000)], 48000)
    expect(ascii(wav, 0, 4)).toBe('RIFF')
    expect(ascii(wav, 8, 8)).toBe('WAVEfmt ')
    expect(u16(wav, 20)).toBe(1)
    expect(u16(wav, 22)).toBe(1)
    expect(u32(wav, 24)).toBe(16000)
    expect(u16(wav, 34)).toBe(16)
    expect(ascii(wav, 36, 4)).toBe('data')
    expect(u32(wav, 40)).toBe(16000 * 2)
    expect(u32(wav, 4)).toBe(wav.length - 8)
  })

  it('downsamples by averaging and joins chunks', () => {
    const wav = encodeWav([new Float32Array([1, 1, 1]), new Float32Array([-1, -1, -1])], 48000)
    expect(u32(wav, 40)).toBe(4)
    expect(i16(wav, 44)).toBe(0x7fff)
    expect(i16(wav, 46)).toBe(-0x8000)
  })

  it('clamps and handles empty input', () => {
    expect(i16(encodeWav([new Float32Array([4])], 16000), 44)).toBe(0x7fff)
    expect(encodeWav([], 16000).length).toBe(44)
  })
})
