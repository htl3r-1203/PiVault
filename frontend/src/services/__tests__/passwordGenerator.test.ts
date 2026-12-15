import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_GENERATOR_OPTIONS,
  GENERATOR_LIMITS,
  GeneratorError,
  clampLength,
  estimateEntropyBits,
  estimatePasswordBits,
  generatePassword,
  strengthOf,
  type GeneratorOptions,
} from '../passwordGenerator'

const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?'
const only = (key: keyof Omit<GeneratorOptions, 'length'>, length = 16): GeneratorOptions => ({
  length,
  lowercase: false,
  uppercase: false,
  digits: false,
  symbols: false,
  [key]: true,
})

afterEach(() => vi.unstubAllGlobals())

describe('generatePassword', () => {
  it('liefert genau die gewünschte Länge', () => {
    for (const length of [GENERATOR_LIMITS.min, 20, 64, GENERATOR_LIMITS.max]) {
      expect(generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length })).toHaveLength(length)
    }
  })

  it('enthält bei jeder Einstellung aus jeder gewählten Zeichenart mindestens ein Zeichen', () => {
    for (let i = 0; i < 300; i++) {
      const pw = generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length: GENERATOR_LIMITS.min })
      expect(pw).toMatch(/[a-z]/)
      expect(pw).toMatch(/[A-Z]/)
      expect(pw).toMatch(/[0-9]/)
      expect([...pw].some((c) => SYMBOLS.includes(c))).toBe(true)
    }
  })

  it('verwendet nur Zeichen der gewählten Arten', () => {
    expect(generatePassword(only('digits', 128))).toMatch(/^[0-9]{128}$/)
    expect(generatePassword(only('lowercase', 128))).toMatch(/^[a-z]{128}$/)
    expect(generatePassword(only('uppercase', 128))).toMatch(/^[A-Z]{128}$/)
    expect([...generatePassword(only('symbols', 128))].every((c) => SYMBOLS.includes(c))).toBe(true)
  })

  it('verweigert eine Konfiguration ohne Zeichenart', () => {
    const none = { ...DEFAULT_GENERATOR_OPTIONS, lowercase: false, uppercase: false, digits: false, symbols: false }
    expect(() => generatePassword(none)).toThrow(GeneratorError)
  })

  it('verweigert ungültige Längen', () => {
    for (const length of [0, -1, GENERATOR_LIMITS.min - 1, GENERATOR_LIMITS.max + 1, 20.5, NaN, Infinity]) {
      expect(() => generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length })).toThrow(GeneratorError)
    }
  })

  it('die Voreinstellung ist sicher (mind. 12 Zeichen, alle Zeichenarten)', () => {
    expect(GENERATOR_LIMITS.min).toBeGreaterThanOrEqual(12)
    expect(DEFAULT_GENERATOR_OPTIONS.length).toBeGreaterThanOrEqual(16)
    expect(estimateEntropyBits(DEFAULT_GENERATOR_OPTIONS)).toBeGreaterThanOrEqual(100)
    expect(strengthOf(estimateEntropyBits(DEFAULT_GENERATOR_OPTIONS)).level).toBe('strong')
  })

  it('erzeugt bei jedem Aufruf ein anderes Passwort', () => {
    const set = new Set(Array.from({ length: 50 }, () => generatePassword(DEFAULT_GENERATOR_OPTIONS)))
    expect(set.size).toBe(50)
  })
})

describe('Zufallsquelle', () => {
  it('benutzt nie Math.random', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random darf nicht verwendet werden')
    })
    try {
      expect(() => generatePassword(DEFAULT_GENERATOR_OPTIONS)).not.toThrow()
    } finally {
      spy.mockRestore()
    }
  })

  it('bricht ohne crypto.getRandomValues ab, statt auf etwas Unsicheres auszuweichen', () => {
    vi.stubGlobal('crypto', undefined)
    expect(() => generatePassword(DEFAULT_GENERATOR_OPTIONS)).toThrow(GeneratorError)
  })

  it('verwirft Zufallswerte aus dem verzerrten Randbereich (Rejection Sampling)', () => {
    // Ungerade Aufrufe liefern 0xFFFFFFFF (liegt im verzerrten Rest für Bereich 10), gerade 0.
    // Mit Rejection Sampling wird jeder 0xFFFFFFFF-Wert verworfen und es entsteht nur '0'.
    // Ohne Verwerfen käme 0xFFFFFFFF % 10 = 5 vor.
    let calls = 0
    vi.stubGlobal('crypto', {
      getRandomValues: (buffer: Uint32Array) => {
        buffer[0] = calls++ % 2 === 0 ? 0xffffffff : 0
        return buffer
      },
    })
    expect(generatePassword(only('digits', 12))).toBe('000000000000')
  })

  it('verteilt die Zeichen gleichmäßig (Chi-Quadrat, bewusst großzügige Schranke)', () => {
    const counts = new Array<number>(10).fill(0)
    const runs = 4000
    for (let i = 0; i < runs; i++) {
      for (const c of generatePassword(only('digits', 12))) counts[Number(c)]!++
    }
    const total = runs * 12
    const expected = total / 10
    const chi2 = counts.reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0)
    // 9 Freiheitsgrade: Überschreitung von 50 hat eine Wahrscheinlichkeit von weniger als 1e-6
    expect(chi2).toBeLessThan(50)
  })
})

describe('clampLength', () => {
  it('begrenzt und rundet', () => {
    expect(clampLength(5)).toBe(GENERATOR_LIMITS.min)
    expect(clampLength(9999)).toBe(GENERATOR_LIMITS.max)
    expect(clampLength('24')).toBe(24)
    expect(clampLength(20.4)).toBe(20)
  })

  it('lehnt ungültige Eingaben ab', () => {
    expect(clampLength('')).toBeNull()
    expect(clampLength('abc')).toBeNull()
    expect(clampLength(NaN)).toBeNull()
    expect(clampLength(Infinity)).toBeNull()
  })
})

describe('estimatePasswordBits (Stärkeanzeige für getippte Passwörter)', () => {
  it('leeres Passwort: 0 Bit', () => {
    expect(estimatePasswordBits('')).toBe(0)
  })

  it('wiederholte Zeichen zählen kaum', () => {
    expect(estimatePasswordBits('aaaaaaaaaaaa')).toBeLessThan(30)
    expect(strengthOf(estimatePasswordBits('aaaaaaaaaaaa')).level).toBe('weak')
  })

  it('mehr Länge und mehr Zeichenarten ergeben höhere Werte', () => {
    const short = estimatePasswordBits('abcdefgh')
    expect(estimatePasswordBits('abcdefghijkl')).toBeGreaterThan(short)
    expect(estimatePasswordBits('abcdEFG1')).toBeGreaterThan(short)
    expect(estimatePasswordBits('abcdEFG1!')).toBeGreaterThan(estimatePasswordBits('abcdEFG12'))
  })

  it('zählt Zeichen nach Codepunkten (Emoji ist ein Zeichen)', () => {
    // 4 verschiedene Codepunkte, Vorrat 64: 4 × log2(64) = 24 Bit (nach UTF-16-Einheiten wären es 48)
    expect(estimatePasswordBits('😀😁😂🤣')).toBe(24)
    expect(estimatePasswordBits('äöüßäöüß')).toBeGreaterThan(0)
  })

  it('ein erzeugtes Passwort wird nie als schwach bewertet', () => {
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword(DEFAULT_GENERATOR_OPTIONS)
      expect(strengthOf(estimatePasswordBits(pw)).level).not.toBe('weak')
    }
  })
})
