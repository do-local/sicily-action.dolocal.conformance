import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

/**
 * The signed conformance report: `{ format, jws }`, where `jws` is a compact
 * JWS (RFC 7515) signed with EdDSA over Ed25519 (RFC 8037) by the Dolocal
 * sandbox. The signature covers the exact bytes of the JWS; nothing is
 * re-serialised before checking it.
 *
 * The same rules are implemented by the sandbox (signer) and by the developer
 * portal (verifier). See `contratti-b3.md` §2 in the Dolocal documentation.
 */
export const FORMATO = 'dolocal-conformance-report/1'
export const TIPO_JWS = 'dolocal-conformance-report+jws'
/** How long a report is valid for the developer portal: 90 days from `issuedAt` (Dolocal's decision). */
export const VALIDITA_GIORNI = 90
/** The largest report the developer portal accepts: 512 KB of JWS. */
export const MASSIMO_BYTE = 512 * 1024
/** How far in the future `issuedAt` may be (clock skew). */
export const TOLLERANZA_FUTURO_MS = 5 * 60 * 1000

/** `valid` (with `expiresAt`), `expired` or `future`, for a report's `issuedAt`. */
export function scadenza(issuedAt, adessoMs = Date.now()) {
  const t = Date.parse(issuedAt)
  if (!Number.isFinite(t)) return { state: 'expired', expiresAt: null }
  const expiresAt = new Date(t + VALIDITA_GIORNI * 86400000).toISOString()
  if (t > adessoMs + TOLLERANZA_FUTURO_MS) return { state: 'future', expiresAt }
  return { state: t + VALIDITA_GIORNI * 86400000 <= adessoMs ? 'expired' : 'valid', expiresAt }
}

const B64URL = /^[A-Za-z0-9_-]*$/
const PREFISSO_PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex')
const PREFISSO_SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')

export const base64url = (byte) => Buffer.from(byte).toString('base64url')

function daBase64url(testo) {
  if (typeof testo !== 'string' || !B64URL.test(testo)) return null
  return Buffer.from(testo, 'base64url')
}

/** `sbx-` and the first 16 hex characters of SHA-256 of the 32 raw bytes of the public key. */
export function kidDi(chiavePubblicaGrezza) {
  return `sbx-${createHash('sha256').update(chiavePubblicaGrezza).digest('hex').slice(0, 16)}`
}

/**
 * A public key from `x` (base64url of the 32 raw bytes), SPKI DER in base64,
 * or PEM `PUBLIC KEY`. `null` when it is none of them.
 */
export function chiavePubblicaDa(valore) {
  const testo = String(valore ?? '').trim()
  let grezza = null
  if (/^[A-Za-z0-9_-]{43}$/.test(testo)) grezza = Buffer.from(testo, 'base64url')
  else {
    const pem = /^-----BEGIN PUBLIC KEY-----([\s\S]+)-----END PUBLIC KEY-----$/.exec(testo)
    const der = pem ? Buffer.from(pem[1].replace(/\s+/g, ''), 'base64') : /^[A-Za-z0-9+/]+={0,2}$/.test(testo) ? Buffer.from(testo, 'base64') : null
    if (der && der.length === 44 && der.subarray(0, 12).equals(PREFISSO_SPKI_ED25519)) grezza = der.subarray(12)
  }
  if (!grezza || grezza.length !== 32) return null
  return {
    x: base64url(grezza),
    kid: kidDi(grezza),
    oggetto: createPublicKey({ key: Buffer.concat([PREFISSO_SPKI_ED25519, grezza]), format: 'der', type: 'spki' }),
  }
}

/** The signing key from its 32-byte seed in base64url. Used by the sandbox and by the tests. */
export function chiaveDiFirmaDa(seme) {
  const grezzo = daBase64url(String(seme ?? '').trim())
  if (!grezzo || grezzo.length !== 32) throw new RangeError('the signing seed must be 32 bytes in base64url')
  const privata = createPrivateKey({ key: Buffer.concat([PREFISSO_PKCS8_ED25519, grezzo]), format: 'der', type: 'pkcs8' })
  const x = createPublicKey(privata).export({ format: 'jwk' }).x
  const grezza = Buffer.from(x, 'base64url')
  return { privata, x, kid: kidDi(grezza), spki: Buffer.concat([PREFISSO_SPKI_ED25519, grezza]).toString('base64') }
}

/** Signs a report object. Returns the file content `{ format, jws }`. */
export function firma(rapporto, chiave) {
  const intestazione = base64url(JSON.stringify({ alg: 'EdDSA', typ: TIPO_JWS, kid: chiave.kid }))
  const contenuto = base64url(JSON.stringify(rapporto))
  const firmato = `${intestazione}.${contenuto}`
  const valore = sign(null, Buffer.from(firmato, 'ascii'), chiave.privata)
  return { format: FORMATO, jws: `${firmato}.${base64url(valore)}` }
}

/**
 * Checks a report file against the given public keys (`x` values).
 * Returns `{ valid: true, report, kid }` or `{ valid: false, reason }`, with
 * `reason` one of `format`, `unknown_key`, `signature`.
 *
 * It checks the signature and the form only. Whether the report belongs to
 * the app under review, is recent enough and is `passed` is for the caller.
 */
export function verificaRapporto(file, chiaviPubbliche) {
  const no = (reason) => ({ valid: false, reason })
  if (!file || typeof file !== 'object' || Array.isArray(file)) return no('format')
  if (file.format !== FORMATO || typeof file.jws !== 'string' || file.jws.length > 2_000_000) return no('format')
  const parti = file.jws.split('.')
  if (parti.length !== 3 || parti.some((p) => !B64URL.test(p) || !p)) return no('format')
  let intestazione
  let rapporto
  try {
    intestazione = JSON.parse(daBase64url(parti[0]).toString('utf8'))
    rapporto = JSON.parse(daBase64url(parti[1]).toString('utf8'))
  } catch {
    return no('format')
  }
  const chiavi = Object.keys(intestazione || {}).sort().join(',')
  if (chiavi !== 'alg,kid,typ' || intestazione.alg !== 'EdDSA' || intestazione.typ !== TIPO_JWS || typeof intestazione.kid !== 'string') {
    return no('format')
  }
  const chiave = (chiaviPubbliche || []).map(chiavePubblicaDa).find((c) => c && c.kid === intestazione.kid)
  if (!chiave) return no('unknown_key')
  const valore = daBase64url(parti[2])
  if (!valore || valore.length !== 64) return no('signature')
  const buona = verify(null, Buffer.from(`${parti[0]}.${parti[1]}`, 'ascii'), chiave.oggetto, valore)
  if (!buona) return no('signature')
  if (!rapporto || typeof rapporto !== 'object' || rapporto.format !== FORMATO) return no('format')
  return { valid: true, report: rapporto, kid: chiave.kid }
}

/** The content of a report WITHOUT checking it: for showing a file, never for deciding anything. */
export function contenutoNonVerificato(file) {
  try {
    const parte = String(file?.jws ?? '').split('.')[1]
    return JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}
