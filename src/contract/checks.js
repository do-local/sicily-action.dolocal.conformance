import { convalida } from './validate.js'
import { schemaDellaRisposta, statiDocumentati } from './openapi.js'

/**
 * **Part 1 — contract coverage.** Every public operation of the Partner API,
 * with valid calls and edge cases, checked against the vendored OpenAPI
 * document. This part tests OUR API: its results go in the report as
 * «client reported» and never decide the verdict. The sandbox corroborates the
 * request ids each result cites against its own request log.
 *
 * Every check returns `{ outcome: 'passed'|'failed'|'skipped', detail, evidence }`.
 */

const ZONA = 'Europe/Rome'

/** `YYYY-MM-DD` of the day `giorni` after today, in Rome. */
export function giornoRoma(giorni, adesso = Date.now()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' })
  return f.format(new Date(adesso + giorni * 86400000))
}

/** The UTC offset of Rome at an instant, as `+01:00`/`+02:00`. */
export function scartoRoma(istante) {
  const parti = new Intl.DateTimeFormat('en-US', { timeZone: ZONA, timeZoneName: 'longOffset' }).formatToParts(new Date(istante))
  const nome = parti.find((p) => p.type === 'timeZoneName')?.value || 'GMT'
  return nome === 'GMT' ? '+00:00' : nome.replace('GMT', '')
}

/** The next last Sunday of March or October after `dal` (a `YYYY-MM-DD`). */
export function prossimoCambioDellOra(dal) {
  const [anno] = dal.split('-').map(Number)
  const candidati = []
  for (const a of [anno, anno + 1]) {
    for (const mese of [3, 10]) {
      const ultimo = new Date(Date.UTC(a, mese, 0))
      ultimo.setUTCDate(ultimo.getUTCDate() - ultimo.getUTCDay())
      candidati.push(ultimo.toISOString().slice(0, 10))
    }
  }
  return candidati.sort().find((g) => g > dal)
}

const prova = (r) => (r && r.requestId ? [{ requestId: r.requestId, method: r.method, path: r.path, status: r.status }] : [])

/** What is wrong with an answer: status, documented status, JSON schema, expected error code and field. */
export function problemi(r, operationId, attesi, { errorCode, field } = {}) {
  const lista = []
  if (r.status === 0) return [`no answer (${r.error})`]
  const stati = Array.isArray(attesi) ? attesi : [attesi]
  if (!stati.includes(r.status)) lista.push(`expected ${stati.join(' or ')}, got ${r.status}${r.body?.errorCode ? ` ${r.body.errorCode}` : ''}`)
  if (!statiDocumentati(operationId).includes(String(r.status))) lista.push(`status ${r.status} is not documented for ${operationId}`)
  const schema = schemaDellaRisposta(operationId, r.status)
  if (schema) {
    if (r.body === null || r.body === undefined) lista.push(`the body is not JSON (Content-Type ${r.headers['content-type'] || 'missing'})`)
    else lista.push(...convalida(r.body, schema).slice(0, 5))
  }
  if (errorCode && r.body?.errorCode !== errorCode) lista.push(`errorCode ${r.body?.errorCode ?? 'missing'} instead of ${errorCode}`)
  if (field && r.body?.field !== field) lista.push(`field ${r.body?.field ?? 'missing'} instead of ${field}`)
  if (!r.requestId) lista.push('no X-Request-Id header')
  return lista
}

function esito(risposte, elenco) {
  const tutte = [risposte].flat().filter(Boolean)
  return { outcome: elenco.length ? 'failed' : 'passed', detail: elenco.length ? elenco.join('; ') : undefined, evidence: tutte.flatMap(prova) }
}

/** One check: one or more calls, one outcome. */
const controllo = (id, operationId, esegui, { serve = [] } = {}) => ({ id, operationId, serve, esegui })

export const CONTROLLI = [
  // ── Authentication ─────────────────────────────────────────────────────
  controllo('getAccount.no_token', 'getAccount', async (c) => {
    const r = await c.api({ path: '/v1/account', senzaToken: true })
    const p = problemi(r, 'getAccount', 401, { errorCode: 'AUTHORIZATION_FAILURE' })
    if (!r.headers['www-authenticate']) p.push('no WWW-Authenticate header on 401')
    return esito(r, p)
  }),
  controllo('getAccount.unknown_token', 'getAccount', async (c) => {
    const r = await c.api({ path: '/v1/account', token: `dlo_sbx_${'a'.repeat(12)}_${'A'.repeat(40)}` })
    return esito(r, problemi(r, 'getAccount', 401, { errorCode: 'AUTHORIZATION_FAILURE' }))
  }),
  controllo('getAccount.ok', 'getAccount', async (c) => {
    const r = await c.api({ path: '/v1/account' })
    return esito(r, problemi(r, 'getAccount', 200))
  }),

  // ── Products ───────────────────────────────────────────────────────────
  controllo('listProducts.ok', 'listProducts', async (c) => {
    const r = await c.api({ path: '/v1/products' })
    const p = problemi(r, 'listProducts', 200)
    if (!(r.body?.data?.products?.length > 0)) p.push('no products: the sandbox supplier should have some')
    return esito(r, p)
  }),
  controllo('getProduct.ok', 'getProduct', async (c) => {
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}` })
    return esito(r, problemi(r, 'getProduct', 200))
  }),
  controllo('getProduct.unknown', 'getProduct', async (c) => {
    const r = await c.api({ path: '/v1/products/CONFORMANCE-UNKNOWN-0' })
    return esito(r, problemi(r, 'getProduct', [400, 404]))
  }),
  controllo('getPricingCategories.ok', 'getPricingCategories', async (c) => {
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/pricing-categories` })
    return esito(r, problemi(r, 'getPricingCategories', 200))
  }),
  controllo('getProductContent.ok', 'getProductContent', async (c) => {
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/content` })
    return esito(r, problemi(r, 'getProductContent', 200))
  }),
  controllo('createProduct.invalid', 'createProduct', async (c) => {
    const r = await c.api({ method: 'POST', path: '/v1/products', json: { data: { requestId: 'conformance-invalid', content: {} } } })
    return esito(r, problemi(r, 'createProduct', 400, { errorCode: 'VALIDATION_FAILURE' }))
  }),
  controllo('createProduct.ok', 'createProduct', async (c) => {
    // One draft per sandbox supplier at most: the requestId is fixed, so a second run gets the same draft back.
    const requestId = `conformance-${String(c.dati.supplierId).slice(-24)}`
    const json = { data: { requestId, content: { activityType: 'tour', cityId: 'it/catania', content: { title: 'Conformance suite draft (sandbox)' } } } }
    const r = await c.api({ method: 'POST', path: '/v1/products', json })
    const p = problemi(r, 'createProduct', 200)
    if (r.status === 200 && r.body?.data?.productId) c.dati.bozza = r.body.data.productId
    return esito(r, p)
  }),
  controllo('updateProduct.stale_revision', 'updateProduct', async (c) => {
    const id = c.dati.bozza || c.dati.productId
    const r = await c.api({ method: 'PATCH', path: `/v1/products/${encodeURIComponent(id)}`, json: { data: { revision: `edit-v1.${'A'.repeat(43)}`, content: { content: { title: 'Conformance suite draft (sandbox)' } } } } })
    return esito(r, problemi(r, 'updateProduct', 409, { errorCode: 'INVALID_STATE' }))
  }),
  controllo('updateProduct.ok', 'updateProduct', async (c) => {
    if (!c.dati.bozza) return { outcome: 'skipped', detail: 'no draft product (createProduct.ok did not pass)', evidence: [] }
    const letta = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.bozza)}/content` })
    const revision = letta.body?.data?.revision
    if (!revision) return esito(letta, ['GET content did not return a revision'])
    const r = await c.api({ method: 'PATCH', path: `/v1/products/${encodeURIComponent(c.dati.bozza)}`, json: { data: { revision, content: { content: { title: 'Conformance suite draft (sandbox)' } } } } })
    return esito([letta, r], problemi(r, 'updateProduct', 200))
  }),

  // ── Availability ───────────────────────────────────────────────────────
  controllo('getAvailabilities.ok', 'getAvailabilities', async (c) => {
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/availabilities`, query: { fromDateTime: giornoRoma(1), toDateTime: giornoRoma(8) } })
    const p = problemi(r, 'getAvailabilities', 200)
    if (!(r.body?.data?.availabilities?.length > 0)) p.push('no departures in the next week')
    return esito(r, p)
  }),
  controllo('getAvailabilities.window_92_days', 'getAvailabilities', async (c) => {
    const a = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/availabilities`, query: { fromDateTime: giornoRoma(1), toDateTime: giornoRoma(92) } })
    const b = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/availabilities`, query: { fromDateTime: giornoRoma(1), toDateTime: giornoRoma(93) } })
    const p = [...problemi(a, 'getAvailabilities', 200).map((x) => `92 days: ${x}`), ...problemi(b, 'getAvailabilities', 400, { errorCode: 'VALIDATION_FAILURE' }).map((x) => `93 days: ${x}`)]
    return esito([a, b], p)
  }),
  controllo('getAvailabilities.offset_required', 'getAvailabilities', async (c) => {
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/availabilities`, query: { fromDateTime: `${giornoRoma(1)}T09:00:00`, toDateTime: giornoRoma(2) } })
    return esito(r, problemi(r, 'getAvailabilities', 400, { errorCode: 'VALIDATION_FAILURE' }))
  }),
  controllo('getAvailabilities.dst_change', 'getAvailabilities', async (c) => {
    const giorno = prossimoCambioDellOra(giornoRoma(1))
    const prima = new Date(`${giorno}T00:00:00Z`)
    const dal = new Date(prima.getTime() - 86400000).toISOString().slice(0, 10)
    const al = new Date(prima.getTime() + 86400000).toISOString().slice(0, 10)
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/availabilities`, query: { fromDateTime: dal, toDateTime: al } })
    const p = problemi(r, 'getAvailabilities', 200)
    const voci = r.body?.data?.availabilities || []
    if (r.status === 200 && !voci.length) p.push(`no departures around the clock change of ${giorno}`)
    for (const v of voci) {
      const atteso = scartoRoma(Date.parse(v.dateTime))
      if (!String(v.dateTime).endsWith(atteso)) p.push(`${v.dateTime}: the offset in Rome at that instant is ${atteso}`)
    }
    return esito(r, p.slice(0, 6))
  }),
  controllo('notifyAvailabilityUpdate.ok', 'notifyAvailabilityUpdate', async (c) => {
    // Pushes back the vacancies just read: nothing changes for the supplier.
    const p0 = c.dati.partenza
    const r = await c.api({ method: 'POST', path: '/v1/notify-availability-update', json: { data: { productId: c.dati.productId, availabilities: [{ dateTime: p0.dateTime, vacancies: p0.vacancies, ...(p0.language ? { language: p0.language } : {}) }] } } })
    return esito(r, problemi(r, 'notifyAvailabilityUpdate', 202))
  }),
  controllo('notifyAvailabilityUpdate.unknown_departure', 'notifyAvailabilityUpdate', async (c) => {
    const giorno = giornoRoma(3)
    const r = await c.api({ method: 'POST', path: '/v1/notify-availability-update', json: { data: { productId: c.dati.productId, availabilities: [{ dateTime: `${giorno}T03:17:00${scartoRoma(Date.parse(`${giorno}T03:17:00Z`))}`, vacancies: 1 }] } } })
    const p = problemi(r, 'notifyAvailabilityUpdate', 400)
    if (!Array.isArray(r.body?.rejected) || !r.body.rejected.length) p.push('a departure that does not exist should be in rejected[]')
    return esito(r, p)
  }),
  controllo('notifyAvailabilityUpdate.too_many_entries', 'notifyAvailabilityUpdate', async (c) => {
    const voci = Array.from({ length: 201 }, (_, i) => ({ dateTime: `${giornoRoma(2)}T09:00:00+01:00`, vacancies: i }))
    const r = await c.api({ method: 'POST', path: '/v1/notify-availability-update', json: { data: { productId: c.dati.productId, availabilities: voci } } })
    return esito(r, problemi(r, 'notifyAvailabilityUpdate', 400, { errorCode: 'VALIDATION_FAILURE' }))
  }),
  controllo('notifyAvailabilityUpdate.malformed_json', 'notifyAvailabilityUpdate', async (c) => {
    const r = await c.api({ method: 'POST', path: '/v1/notify-availability-update', body: '{"data": {', headers: { 'Content-Type': 'application/json' } })
    return esito(r, problemi(r, 'notifyAvailabilityUpdate', 400, { errorCode: 'VALIDATION_FAILURE' }))
  }),
  controllo('notifyAvailabilityUpdate.not_json', 'notifyAvailabilityUpdate', async (c) => {
    const r = await c.api({ method: 'POST', path: '/v1/notify-availability-update', body: '--x\r\nContent-Disposition: form-data; name="data"\r\n\r\n{}\r\n--x--\r\n', headers: { 'Content-Type': 'multipart/form-data; boundary=x' } })
    return esito(r, problemi(r, 'notifyAvailabilityUpdate', 415, { errorCode: 'VALIDATION_FAILURE' }))
  }),
  controllo('closeAvailabilities.ok', 'closeAvailabilities', async (c) => {
    // A day far ahead, reopened right after by openAvailabilities.ok.
    const r = await c.api({ method: 'POST', path: `/v1/products/${encodeURIComponent(c.dati.productId)}/availabilities/close`, json: { data: { fromDateTime: giornoRoma(80), toDateTime: giornoRoma(80), reason: 'OTHER' } } })
    return esito(r, problemi(r, 'closeAvailabilities', 200))
  }),
  controllo('openAvailabilities.ok', 'openAvailabilities', async (c) => {
    const r = await c.api({ method: 'POST', path: `/v1/products/${encodeURIComponent(c.dati.productId)}/availabilities/open`, json: { data: { fromDateTime: giornoRoma(80), toDateTime: giornoRoma(80) } } })
    return esito(r, problemi(r, 'openAvailabilities', 200))
  }),

  // ── Pricing ────────────────────────────────────────────────────────────
  controllo('getSeasons.ok', 'getSeasons', async (c) => {
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/seasons` })
    if (r.status === 200) c.dati.stagioni = r.body?.data
    return esito(r, problemi(r, 'getSeasons', 200))
  }),
  controllo('replaceSeasons.stale_revision', 'replaceSeasons', async (c) => {
    const s = c.dati.stagioni
    if (!s) return { outcome: 'skipped', detail: 'getSeasons.ok did not pass', evidence: [] }
    const r = await c.api({ method: 'PUT', path: `/v1/products/${encodeURIComponent(c.dati.productId)}/seasons`, json: { data: { revision: `${s.revision}-stale`, schedule: s.schedule, seasons: s.seasons } } })
    return esito(r, problemi(r, 'replaceSeasons', 409, { errorCode: 'INVALID_STATE' }))
  }),
  controllo('replaceSeasons.same_content', 'replaceSeasons', async (c) => {
    // Reads, then writes back exactly what it read with the revision it read.
    const letta = await c.api({ path: `/v1/products/${encodeURIComponent(c.dati.productId)}/seasons` })
    const s = letta.body?.data
    if (letta.status !== 200 || !s) return esito(letta, problemi(letta, 'getSeasons', 200))
    const r = await c.api({ method: 'PUT', path: `/v1/products/${encodeURIComponent(c.dati.productId)}/seasons`, json: { data: { revision: s.revision, schedule: s.schedule, seasons: s.seasons } } })
    return esito([letta, r], problemi(r, 'replaceSeasons', 200))
  }),

  // ── Bookings ───────────────────────────────────────────────────────────
  controllo('listBookings.ok', 'listBookings', async (c) => {
    const r = await c.api({ path: '/v1/bookings', query: { pageSize: 10 } })
    return esito(r, problemi(r, 'listBookings', 200))
  }),
  controllo('listBookings.updated_since', 'listBookings', async (c) => {
    const r = await c.api({ path: '/v1/bookings', query: { updatedSince: new Date(Date.now() - 86400000).toISOString().replace(/\.\d+Z$/, 'Z') } })
    return esito(r, problemi(r, 'listBookings', 200))
  }),
  controllo('listBookings.page_size_too_large', 'listBookings', async (c) => {
    const r = await c.api({ path: '/v1/bookings', query: { pageSize: 101 } })
    return esito(r, problemi(r, 'listBookings', 400, { errorCode: 'VALIDATION_FAILURE', field: 'pageSize' }))
  }),
  controllo('listBookings.pagination', 'listBookings', async (c) => {
    const r = await c.api({ path: '/v1/bookings', query: { pageSize: 1, page: 1 } })
    const p = problemi(r, 'listBookings', 200)
    const pg = r.body?.pagination
    if (pg && (pg.pageSize !== 1 || pg.page !== 1 || (r.body?.data?.bookings || []).length > 1)) p.push('pagination does not match pageSize=1, page=1')
    return esito(r, p)
  }),
  controllo('getBooking.ok', 'getBooking', async (c) => {
    const r = await c.api({ path: `/v1/bookings/${encodeURIComponent(c.dati.prenotazione)}` })
    const p = problemi(r, 'getBooking', 200)
    if (r.body?.data?.bookingReference && r.body.data.bookingReference !== c.dati.prenotazione) p.push('another booking came back')
    return esito(r, p)
  }, { serve: ['prenotazione'] }),
  controllo('getBooking.unknown', 'getBooking', async (c) => {
    const r = await c.api({ path: '/v1/bookings/DL-CONFORMANCE-0' })
    return esito(r, problemi(r, 'getBooking', 404))
  }),
  controllo('confirmBooking.ok', 'confirmBooking', async (c) => {
    const r = await c.api({ method: 'POST', path: `/v1/bookings/${encodeURIComponent(c.dati.richiestaDaConfermare)}/confirm` })
    return esito(r, problemi(r, 'confirmBooking', 200))
  }, { serve: ['richiestaDaConfermare'] }),
  controllo('confirmBooking.twice', 'confirmBooking', async (c) => {
    const r = await c.api({ method: 'POST', path: `/v1/bookings/${encodeURIComponent(c.dati.richiestaDaConfermare)}/confirm` })
    // Confirming twice is either idempotent (200) or refused as a state conflict (409): both are documented.
    return esito(r, problemi(r, 'confirmBooking', [200, 409]))
  }, { serve: ['richiestaDaConfermare'] }),
  controllo('rejectBooking.ok', 'rejectBooking', async (c) => {
    const r = await c.api({ method: 'POST', path: `/v1/bookings/${encodeURIComponent(c.dati.richiestaDaRifiutare)}/reject`, json: { data: { reason: 'SUPPLIER_UNAVAILABLE' } } })
    return esito(r, problemi(r, 'rejectBooking', 200))
  }, { serve: ['richiestaDaRifiutare'] }),
  controllo('rejectBooking.confirmed', 'rejectBooking', async (c) => {
    const r = await c.api({ method: 'POST', path: `/v1/bookings/${encodeURIComponent(c.dati.prenotazione)}/reject`, json: { data: { reason: 'OTHER' } } })
    return esito(r, problemi(r, 'rejectBooking', 409, { errorCode: 'INVALID_STATE' }))
  }, { serve: ['prenotazione'] }),
  controllo('redeemBooking.documented', 'redeemBooking', async (c) => {
    // A booking for a future day: redeeming it is either allowed or refused; the answer must be documented.
    const r = await c.api({ method: 'POST', path: '/v1/redeem-booking', json: { data: { bookingReference: c.dati.prenotazione } } })
    return esito(r, problemi(r, 'redeemBooking', [200, 400, 404]))
  }, { serve: ['prenotazione'] }),
  controllo('redeemTicket.unknown', 'redeemTicket', async (c) => {
    const r = await c.api({ method: 'POST', path: '/v1/redeem-ticket', json: { data: { ticketCode: 'CONFORMANCE-0', bookingReference: c.dati.prenotazione } } })
    return esito(r, problemi(r, 'redeemTicket', [400, 404]))
  }, { serve: ['prenotazione'] }),

  // ── Messages and reviews ───────────────────────────────────────────────
  controllo('listConversations.ok', 'listConversations', async (c) => {
    const r = await c.api({ path: '/v1/messages' })
    return esito(r, problemi(r, 'listConversations', 200))
  }),
  controllo('getBookingMessages.ok', 'getBookingMessages', async (c) => {
    const r = await c.api({ path: `/v1/bookings/${encodeURIComponent(c.dati.prenotazione)}/messages` })
    return esito(r, problemi(r, 'getBookingMessages', 200))
  }, { serve: ['prenotazione'] }),
  controllo('sendBookingMessage.ok', 'sendBookingMessage', async (c) => {
    const r = await c.api({ method: 'POST', path: `/v1/bookings/${encodeURIComponent(c.dati.prenotazione)}/messages`, json: { data: { requestId: `conformance-${c.runId}`.slice(0, 64).replace(/[^A-Za-z0-9_-]/g, '-'), text: 'Message from the conformance suite (sandbox).' } } })
    // A conversation may be closed for this booking (409 INVALID_STATE, documented).
    return esito(r, problemi(r, 'sendBookingMessage', [200, 409]))
  }, { serve: ['prenotazione'] }),
  controllo('listReviews.ok', 'listReviews', async (c) => {
    const r = await c.api({ path: '/v1/reviews' })
    return esito(r, problemi(r, 'listReviews', 200))
  }),
  controllo('listReviews.page_size_zero', 'listReviews', async (c) => {
    const r = await c.api({ path: '/v1/reviews', query: { pageSize: 0 } })
    return esito(r, problemi(r, 'listReviews', 400, { errorCode: 'VALIDATION_FAILURE' }))
  }),

  // ── Webhooks (the key-style subscriptions under /v1/webhooks) ──────────
  controllo('listWebhooks.ok', 'listWebhooks', async (c) => {
    const r = await c.api({ path: '/v1/webhooks' })
    return esito(r, problemi(r, 'listWebhooks', 200))
  }),
  controllo('createWebhook.not_https', 'createWebhook', async (c) => {
    const r = await c.api({ method: 'POST', path: '/v1/webhooks', json: { data: { url: 'http://example.com/hook', events: ['BOOKING_UPDATE'] } } })
    return esito(r, problemi(r, 'createWebhook', 400, { errorCode: 'VALIDATION_FAILURE' }))
  }),
  controllo('createWebhook.lifecycle', 'createWebhook', async (c) => {
    const creata = await c.api({ method: 'POST', path: '/v1/webhooks', json: { data: { url: 'https://example.com/dolocal-conformance', events: ['BOOKING_UPDATE'] } } })
    const p = problemi(creata, 'createWebhook', [201, 409])
    const id = creata.body?.data?.id
    const risposte = [creata]
    if (creata.status === 201 && id) {
      const prova1 = await c.api({ method: 'POST', path: `/v1/webhooks/${encodeURIComponent(id)}/test` })
      p.push(...problemi(prova1, 'testWebhook', [200, 409, 429]).map((x) => `test: ${x}`))
      const riprendi = await c.api({ method: 'POST', path: `/v1/webhooks/${encodeURIComponent(id)}/resume` })
      p.push(...problemi(riprendi, 'resumeWebhook', [200, 409]).map((x) => `resume: ${x}`))
      const via = await c.api({ method: 'DELETE', path: `/v1/webhooks/${encodeURIComponent(id)}` })
      p.push(...problemi(via, 'deleteWebhook', 200).map((x) => `delete: ${x}`))
      const ancora = await c.api({ method: 'DELETE', path: `/v1/webhooks/${encodeURIComponent(id)}` })
      p.push(...problemi(ancora, 'deleteWebhook', 404).map((x) => `delete again: ${x}`))
      risposte.push(prova1, riprendi, via, ancora)
    }
    return esito(risposte, p)
  }),
  controllo('deleteWebhook.unknown', 'deleteWebhook', async (c) => {
    const r = await c.api({ method: 'DELETE', path: '/v1/webhooks/whs_conformance0' })
    return esito(r, problemi(r, 'deleteWebhook', 404))
  }),
  controllo('resumeWebhook.unknown', 'resumeWebhook', async (c) => {
    const r = await c.api({ method: 'POST', path: '/v1/webhooks/whs_conformance0/resume' })
    return esito(r, problemi(r, 'resumeWebhook', 404))
  }),
  controllo('testWebhook.unknown', 'testWebhook', async (c) => {
    const r = await c.api({ method: 'POST', path: '/v1/webhooks/whs_conformance0/test' })
    return esito(r, problemi(r, 'testWebhook', 404))
  }),

  // ── Scopes and revocation ──────────────────────────────────────────────
  controllo('scopes.insufficient', 'listBookings', async (c) => {
    if (!c.tokenRistretto) return { outcome: 'skipped', detail: 'no narrowed token (the app has only products:read approved, or the sandbox refused the narrowed connection)', evidence: [] }
    const r = await c.api({ path: '/v1/bookings', token: c.tokenRistretto })
    const p = problemi(r, 'listBookings', 403, { errorCode: 'INSUFFICIENT_SCOPE' })
    if (r.body && !r.body.requiredScope) p.push('no requiredScope in the error')
    return esito(r, p)
  }),
  controllo('token.revoked', 'getAccount', async (c) => {
    if (!c.revoca) return { outcome: 'skipped', detail: 'no token to revoke', evidence: [] }
    const { token, revocata } = await c.revoca()
    // The verification of a token is cached for up to 30 seconds per process (documented): poll for 45 s.
    const fine = Date.now() + 45000
    let r
    do {
      r = await c.api({ path: '/v1/account', token })
      if (r.status === 401) break
      await new Promise((ok) => setTimeout(ok, 5000))
    } while (Date.now() < fine)
    const p = revocata.status === 200 ? [] : [`/oauth/revoke answered ${revocata.status}`]
    p.push(...problemi(r, 'getAccount', 401, { errorCode: 'AUTHORIZATION_FAILURE' }))
    return esito([revocata, r], p)
  }),
]
