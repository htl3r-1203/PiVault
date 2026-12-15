import { afterEach, describe, expect, it, vi } from 'vitest'
import { CryptoFormatError } from '../errors'
import { UUID_BYTES, bytesToUuid, generateUuid, isUuidV4, uuidToBytes } from '../uuid'
import { toHex } from './helpers'

afterEach(() => vi.restoreAllMocks())

describe('generateUuid', () => {
  it('liefert kanonische UUIDv4 (Version 4, Variante 10xx, Kleinschreibung)', () => {
    for (let i = 0; i < 200; i++) {
      const id = generateUuid()
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(isUuidV4(id)).toBe(true)
    }
  })

  it('ist zufällig (keine Wiederholung in 1000 Werten)', () => {
    expect(new Set(Array.from({ length: 1000 }, () => generateUuid())).size).toBe(1000)
  })

  it('setzt Version und Variante auch bei ungünstigen Zufallsbytes (alles 0x00 bzw. 0xFF)', () => {
    for (const fill of [0x00, 0xff]) {
      vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint8Array) => a.fill(fill)) as never)
      const id = generateUuid()
      vi.restoreAllMocks()
      expect(isUuidV4(id)).toBe(true)
    }
  })

  it('benutzt ausschließlich crypto.getRandomValues, nie Math.random', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random verboten')
    })
    try {
      expect(() => generateUuid()).not.toThrow()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('uuidToBytes / bytesToUuid', () => {
  it('feste Vektoren: Bytes in Textreihenfolge', () => {
    expect(toHex(uuidToBytes('01234567-89ab-4cde-8f01-23456789abcd'))).toBe('0123456789ab4cde8f0123456789abcd')
    expect(bytesToUuid(uuidToBytes('fedcba98-7654-4321-a0b1-c2d3e4f5a6b7'))).toBe('fedcba98-7654-4321-a0b1-c2d3e4f5a6b7')
  })

  it('Hin- und Rückweg ergeben dieselbe ID', () => {
    for (let i = 0; i < 100; i++) {
      const id = generateUuid()
      expect(bytesToUuid(uuidToBytes(id))).toBe(id)
      expect(uuidToBytes(id)).toHaveLength(UUID_BYTES)
    }
  })

  it.each([
    ['Großbuchstaben', '01234567-89AB-4CDE-8F01-23456789ABCD'],
    ['ohne Bindestriche', '0123456789ab4cde8f0123456789abcd'],
    ['Leerzeichen am Anfang', ' 01234567-89ab-4cde-8f01-23456789abcd'],
    ['Zeilenumbruch am Ende', '01234567-89ab-4cde-8f01-23456789abcd\n'],
    ['Version 1', '01234567-89ab-1cde-8f01-23456789abcd'],
    ['Variante 11xx', '01234567-89ab-4cde-cf01-23456789abcd'],
    ['Nil-UUID', '00000000-0000-0000-0000-000000000000'],
    ['Max-UUID', 'ffffffff-ffff-ffff-ffff-ffffffffffff'],
    ['zu lang', '01234567-89ab-4cde-8f01-23456789abcd0'],
    ['Nicht-Hex-Zeichen', '0123456g-89ab-4cde-8f01-23456789abcd'],
    ['leer', ''],
  ])('lehnt ab: %s', (_name, value) => {
    expect(isUuidV4(value)).toBe(false)
    expect(() => uuidToBytes(value)).toThrow(CryptoFormatError)
  })

  it.each([[null], [undefined], [123], [{}], [[]], [new Uint8Array(16)]])('lehnt Nicht-Text ab: %j', (value) => {
    expect(isUuidV4(value)).toBe(false)
    expect(() => uuidToBytes(value)).toThrow(CryptoFormatError)
  })

  it('bytesToUuid verlangt genau 16 Byte', () => {
    expect(() => bytesToUuid(new Uint8Array(15))).toThrow(CryptoFormatError)
    expect(() => bytesToUuid(new Uint8Array(17))).toThrow(CryptoFormatError)
    expect(() => bytesToUuid([] as unknown as Uint8Array)).toThrow(CryptoFormatError)
  })
})
