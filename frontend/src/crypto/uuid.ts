// UUIDv4 (RFC 9562, Abschnitt 5.4) für Tresor- und Eintrags-IDs.
//
// Die IDs werden vom CLIENT erzeugt (128 Bit aus crypto.getRandomValues), damit sie schon vor der
// Verschlüsselung feststehen: Sie sind Teil des AAD (siehe format.ts). Der Server speichert sie als
// BINARY(16) und lehnt Kollisionen ab.
//
// Kanonische Textform (in JSON und URLs): 36 Zeichen, kleingeschrieben, "8-4-4-4-12", Version 4,
// Variante 10xx. Alles andere (Großbuchstaben, andere Versionen, Nil-UUID, fehlende Bindestriche) wird
// abgelehnt, damit es für dieselbe ID genau eine Darstellung gibt.

import { CryptoFormatError } from './errors'
import { randomBytes } from './random'

export const UUID_BYTES = 16

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4.test(value)
}

/** Erzeugt eine neue zufällige UUIDv4 (kanonische Textform). */
export function generateUuid(): string {
  const bytes = randomBytes(UUID_BYTES)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40 // Version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // Variante 10xx
  return bytesToUuid(bytes)
}

/** 16 Rohbytes -> kanonische Textform. Es werden keine Versions-/Variantenbits geprüft (nur Länge). */
export function bytesToUuid(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.length !== UUID_BYTES) {
    throw new CryptoFormatError('Eine UUID besteht aus genau 16 Byte.')
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Kanonische UUIDv4-Textform -> 16 Rohbytes (Reihenfolge wie im Text, von links nach rechts). */
export function uuidToBytes(uuid: unknown): Uint8Array {
  if (!isUuidV4(uuid)) throw new CryptoFormatError('Ungültige ID: erwartet wird eine UUIDv4 in Kleinschreibung.')
  const hex = uuid.replaceAll('-', '')
  const out = new Uint8Array(UUID_BYTES)
  for (let i = 0; i < UUID_BYTES; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}
