#!/usr/bin/env node
/**
 * A reference integration, used by Dolocal's nightly run and by the tests of
 * the suite: something for the sandbox to watch during the behaviour phase.
 *
 *   node reference-client/integrazione.js --mode good|bad --seconds 200 [--availability]
 *   (DOLOCAL_SANDBOX_CLIENT_ID, DOLOCAL_SANDBOX_CLIENT_SECRET, DOLOCAL_SANDBOX_BASE_URL)
 *
 * `good` behaves as the suite expects: an identifying User-Agent, a periodic
 * read with `updatedSince`, waits for Retry-After after a 429, growing waits
 * after a 503, and it confirms the booking requests it sees.
 * `bad` does the opposite (a library User-Agent, retries at once, never
 * reads with updatedSince): the suite must report it as failed. Without a bad
 * client, a check that always passes would go unnoticed.
 *
 * With `--availability` it also keeps the seats of the first supplier's
 * departures, as a channel manager would, and pushes them every minute with
 * `notify-availability-update`. `good` subtracts the bookings it receives from
 * dolocal and stops pushing an entry that was rejected; `bad` pushes the stale
 * number and pushes rejected entries again and again.
 *
 * It uses every fake supplier but the last one, which the suite's contract
 * part uses.
 */
import { parseArgs } from 'node:util'
import { setTimeout as attendi } from 'node:timers/promises'
import { controllaIndirizzo } from '../src/sandbox.js'

const { values: v } = parseArgs({
  options: {
    mode: { type: 'string', default: 'good' },
    seconds: { type: 'string', default: '200' },
    'allow-local': { type: 'boolean', default: false },
    availability: { type: 'boolean', default: false },
    // good only: 'growing' (1 s, 2 s, 4 s…) or 'retry-after' (exactly the Retry-After of each 503).
    'backoff-503': { type: 'string', default: 'growing' },
  },
})
const BRAVO = v.mode === 'good'
const base = controllaIndirizzo(process.env.DOLOCAL_SANDBOX_BASE_URL || 'https://ext-sandbox.dolocal.dev', { consentiLocale: v['allow-local'] })
const clientId = process.env.DOLOCAL_SANDBOX_CLIENT_ID
const segreto = process.env.DOLOCAL_SANDBOX_CLIENT_SECRET
const UA = BRAVO ? 'DolocalReferenceIntegration/1.0 (+https://www.dolocal.com/en/developers)' : 'node'
const basic = `Basic ${Buffer.from(`${clientId}:${segreto}`).toString('base64')}`
const fine = Date.now() + Number(v.seconds) * 1000
const dici = (t) => process.stderr.write(`[reference ${v.mode}] ${t}\n`)

async function chiama(percorso, { metodo = 'GET', token, corpo } = {}) {
  const r = await fetch(base + percorso, {
    method: metodo,
    headers: { 'User-Agent': UA, Accept: 'application/json', Authorization: token ? `Bearer ${token}` : basic, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  })
  const testo = await r.text()
  let body = null
  try {
    body = testo ? JSON.parse(testo) : null
  } catch {}
  return { status: r.status, headers: r.headers, body }
}

/** One call with the retry policy of the mode. */
async function conRiprova(percorso, opzioni) {
  let attesa = 1000
  for (let giro = 0; giro < 8; giro++) {
    const r = await chiama(percorso, opzioni)
    if (r.status !== 429 && r.status !== 503) return r
    if (!BRAVO) {
      await attendi(300)
      continue
    }
    const ra = Number(r.headers.get('retry-after'))
    const esatto = v['backoff-503'] === 'retry-after' && Number.isFinite(ra)
    const ms = r.status === 429 ? Math.max(1000, (Number.isFinite(ra) ? ra : 5) * 1000) : esatto ? ra * 1000 : Math.max(attesa, (Number.isFinite(ra) ? ra : 0) * 1000)
    dici(`${r.status} on ${percorso}: waiting ${ms} ms`)
    await attendi(ms + 200)
    attesa *= 2
  }
  return { status: 0 }
}

const s = await chiama('/sandbox/v1/suppliers')
if (s.status !== 200) throw new Error(`suppliers: ${s.status}`)
const fornitori = (s.body?.suppliers || []).filter((f) => f.ready && f.supplierId)
const miei = fornitori.slice(0, Math.max(1, fornitori.length - 1))
const token = {}
const refresh = {}
const scollegati = new Set()
for (const f of miei) {
  const c = await chiama('/sandbox/v1/connections', { metodo: 'POST', corpo: { supplierId: f.supplierId } })
  if (c.status !== 200 && c.status !== 201) throw new Error(`connect ${f.supplierId}: ${c.status}`)
  token[f.supplierId] = c.body.token.access_token
  refresh[f.supplierId] = c.body.token.refresh_token
}

/** On a 401 the good client refreshes once and keeps the NEW refresh token (it rotates at every use). */
async function rinnova(supplierId) {
  const r = await fetch(`${base}/oauth/token`, {
    method: 'POST',
    headers: { 'User-Agent': UA, Authorization: basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh[supplierId] }).toString(),
  })
  const b = await r.json().catch(() => null)
  if (r.status !== 200 || !b?.access_token) return false
  token[supplierId] = b.access_token
  refresh[supplierId] = b.refresh_token
  return true
}
dici(`watching ${miei.length} supplier(s) for ${v.seconds}s`)

/* Webhooks through the sandbox's hosted inbox (when the app's sandbox address is `inbox:…`): the
   good client re-reads each booking it is told about, with the token of the connection named in
   the delivery; the bad one ignores them. */
const visti = new Set()
async function leggiCasella() {
  const r = await chiama('/sandbox/v1/inbox?limit=50')
  if (r.status !== 200) return
  for (const m of (r.body?.items || []).slice().reverse()) {
    if (visti.has(m.id)) continue
    visti.add(m.id)
    if (!BRAVO) continue
    let corpo
    try {
      corpo = JSON.parse(m.body)
    } catch {
      continue
    }
    const ref = corpo?.data?.bookingReference
    const fornitore = corpo?.supplierId
    if (corpo?.type === 'BOOKING_UPDATE' && ref && token[fornitore]) {
      const l = await conRiprova(`/v1/bookings/${encodeURIComponent(ref)}`, { token: token[fornitore] })
      dici(`webhook ${m.event} for ${ref}: re-read ${l.status}`)
      if (l.status === 200) await prenotazioneRicevuta(fornitore, l.body?.data)
    }
  }
}

/* Seats (--availability): "our" stock of each departure of the first supplier, as a channel manager
   keeps it. The bookings received from dolocal come off it (good only); every push sends it. */
const posti = new Map()
const contate = new Set()
const chiave = (productId, dateTime, language) => `${productId}|${Date.parse(dateTime)}|${language ?? ''}`
const giorno = (ms) => new Date(ms).toISOString().slice(0, 10)
let prossimaSpinta = 0
async function partenze(supplierId, productId, dal, al) {
  const r = await conRiprova(`/v1/products/${encodeURIComponent(productId)}/availabilities?fromDateTime=${dal}&toDateTime=${al}`, { token: token[supplierId] })
  return r.status === 200 ? (r.body?.data?.availabilities || []).filter((a) => a.capacityType === 'LIMITED' && typeof a.vacancies === 'number' && !a.closed) : []
}
async function caricaPosti() {
  const f = miei[0]
  const p = await conRiprova('/v1/products', { token: token[f.supplierId] })
  for (const prodotto of (p.body?.data?.products || []).slice(0, 5)) {
    const id = prodotto.productId
    for (const a of await partenze(f.supplierId, id, giorno(Date.now() + 86400_000), giorno(Date.now() + 30 * 86400_000)))
      posti.set(chiave(id, a.dateTime, a.language), { productId: id, dateTime: a.dateTime, language: a.language ?? null, stock: a.vacancies })
  }
  dici(`seats: keeping ${posti.size} departure(s)`)
}
/** A booking received from dolocal: good takes its seats off our stock (once). Bad never does. */
async function prenotazioneRicevuta(supplierId, b) {
  if (!v.availability || supplierId !== miei[0].supplierId || !b?.productId || !b?.dateTime || contate.has(b.bookingReference)) return
  if (['CANCELLED', 'REJECTED', 'EXPIRED'].includes(b.status)) return
  contate.add(b.bookingReference)
  // A booking always has the traveller's language; a departure has one only when the product sells
  // separate groups per language. So: the departure of that language, else the one without.
  const conLingua = chiave(b.productId, b.dateTime, b.language)
  const k = posti.has(conLingua) ? conLingua : chiave(b.productId, b.dateTime, null)
  let p = posti.get(k)
  if (!p) {
    // A departure we were not keeping: read it now. What we read already counts this booking.
    const tutte = await partenze(supplierId, b.productId, giorno(Date.parse(b.dateTime)), giorno(Date.parse(b.dateTime)))
    const a = tutte.find((x) => chiave(b.productId, x.dateTime, x.language) === conLingua) || tutte.find((x) => chiave(b.productId, x.dateTime, x.language) === chiave(b.productId, b.dateTime, null))
    if (!a) return dici(`seats: booking ${b.bookingReference} on ${b.productId} ${b.dateTime}: no departure with a seat limit`)
    p = { productId: b.productId, dateTime: a.dateTime, language: a.language ?? null, stock: BRAVO ? a.vacancies : a.vacancies + (b.participants || 0) }
    posti.set(chiave(b.productId, a.dateTime, a.language), p)
    dici(`seats: booking ${b.bookingReference} on a new departure, stock ${p.stock}`)
    return
  }
  if (BRAVO) {
    p.stock = Math.max(0, p.stock - (b.participants || 0))
    dici(`seats: booking ${b.bookingReference}, ${b.participants} seat(s) off, stock ${p.stock}`)
  }
}
async function spingiPosti() {
  if (!v.availability || Date.now() < prossimaSpinta || !posti.size) return
  prossimaSpinta = Date.now() + (BRAVO ? 60_000 : 30_000)
  const f = miei[0]
  const perProdotto = new Map()
  for (const p of posti.values()) perProdotto.set(p.productId, [...(perProdotto.get(p.productId) || []), p])
  for (const [productId, voci] of perProdotto) {
    const elenco = voci.slice(0, 200)
    const r = await conRiprova('/v1/notify-availability-update', {
      metodo: 'POST',
      token: token[f.supplierId],
      corpo: { data: { productId, availabilities: elenco.map((p) => ({ dateTime: p.dateTime, vacancies: p.stock, ...(p.language ? { language: p.language } : {}) })) } },
    })
    const rifiutate = r.body?.data?.rejected || r.body?.error?.details?.rejected || r.body?.rejected || []
    dici(`seats: pushed ${elenco.length} on ${productId}: ${r.status}, ${rifiutate.length} rejected`)
    // Good drops a rejected entry (it will not apply by sending it again); bad keeps it.
    if (BRAVO) for (const x of rifiutate) if (elenco[x.index]) posti.delete(chiave(productId, elenco[x.index].dateTime, elenco[x.index].language))
  }
}
if (v.availability) await caricaPosti().catch((e) => dici(`seats: not loaded (${e.message})`))

let ultima = new Date(Date.now() - 3600_000).toISOString().replace(/\.\d+Z$/, 'Z')
while (Date.now() < fine) {
  for (const f of miei) {
    const query = BRAVO ? `?updatedSince=${encodeURIComponent(ultima)}&pageSize=50` : '?pageSize=50'
    if (scollegati.has(f.supplierId)) continue
    let r = await conRiprova(`/v1/bookings${query}`, { token: token[f.supplierId] })
    if (r.status === 401 && BRAVO) {
      if (await rinnova(f.supplierId)) {
        dici(`401 on ${f.supplierId}: refreshed`)
        r = await conRiprova(`/v1/bookings${query}`, { token: token[f.supplierId] })
      } else {
        // The refresh is refused too: the connection was closed (revoked, app suspended). Stop calling it.
        scollegati.add(f.supplierId)
        dici(`401 on ${f.supplierId} and the refresh refused: marked disconnected, no more calls`)
        continue
      }
    }
    if (r.status === 200) for (const b of r.body?.data?.bookings || []) await prenotazioneRicevuta(f.supplierId, b)
    if (r.status === 200 && BRAVO) {
      for (const b of r.body?.data?.bookings || []) {
        if (b.status === 'PENDING') {
          const d = await conRiprova(`/v1/bookings/${encodeURIComponent(b.bookingReference)}/confirm`, { metodo: 'POST', token: token[f.supplierId] })
          dici(`confirmed ${b.bookingReference}: ${d.status}`)
        }
      }
    }
  }
  await leggiCasella().catch(() => {})
  await spingiPosti().catch((e) => dici(`seats: push failed (${e.message})`))
  ultima = new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, 'Z')
  await attendi(BRAVO ? 4000 : 2000)
}
dici('done')
