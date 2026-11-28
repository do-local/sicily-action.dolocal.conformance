import { setTimeout as attendi } from 'node:timers/promises'

/**
 * **Part 2 — the behaviour of your integration.** The suite cannot look into
 * your system: it provokes events in the sandbox and the SANDBOX watches, in
 * its own request log, what your integration does next. Your integration must
 * be running against the sandbox, with the same app, during this phase.
 *
 * In this phase the suite itself calls only `/sandbox/v1/*`, never `/v1/*`:
 * every `/v1/*` request of your app in the window is your integration's.
 */
export async function eseguiComportamento({ sandbox, runId, fornitori, secondi, capacita, prodottiDaPrenotare = {}, avviso = () => {} }) {
  const fase = await sandbox.iniziaComportamento(runId)
  const protocollo = fase.protocol || {}
  const minimo = Number(protocollo.minBehaviourSeconds) || 300
  const durata = Math.max(minimo, secondi || 0)
  const scenari = []
  const fornitore = fornitori[0]

  const lancia = async (nome, parametri) => {
    try {
      const e = await sandbox.scenario(nome, parametri)
      const connectionId = e.result?.connectionId || e.result?.connection?.connectionId || e.connectionId
      const d = e.result?.departure || e.result
      const departure = nome === 'availability.departure_removed' && d?.productId && d?.dateTime ? { productId: d.productId, dateTime: d.dateTime, language: d.language ?? null } : null
      scenari.push({ name: nome, runId: e.runId, ...(e.result?.bookingReference ? { bookingReference: e.result.bookingReference } : {}), ...(connectionId ? { connectionId } : {}), ...(departure ? { departure } : {}) })
      avviso(`scenario ${nome}: done`)
    } catch (errore) {
      scenari.push({ name: nome, error: String(errore.message).slice(0, 200) })
      avviso(`scenario ${nome}: ${errore.message}`)
    }
  }

  // The booking scenarios on an explicit product when one is given (without it the sandbox picks one).
  const prenota = (f) => ({ supplierId: f.supplierId, ...(prodottiDaPrenotare[f.supplierId] ? { productId: prodottiDaPrenotare[f.supplierId] } : {}) })

  const inizio = Date.now()
  const a = (secondi) => attendiFinoA(inizio + secondi * 1000, avviso)
  avviso('OAuth: during this phase, connect one fake supplier through YOUR app\'s own OAuth flow (authorize with PKCE S256 and state, consent as the fake admin shown on the sandbox page, exchange the code once). Without it the checks oauth.pkce_state and oauth.code_once are not observed.')
  // 0 s: a 429, a booking request, and a booking on each of the first two suppliers (the webhook
  // scenarios start from an event already delivered on each connection; the engine runs every minute).
  await lancia('api.rate_limited', { count: protocollo.rateLimitedCount ?? 2, retryAfter: protocollo.retryAfterSeconds ?? 5 })
  // Seats (contratti-b3 §9.4): a trap on the next push of the first supplier's connection, armed BEFORE
  // the booking that makes any integration push its seats. The first entry of that push is refused,
  // and that departure stays refused: a good integration does not push it again in a loop.
  if (capacita.includes('availability')) await lancia('availability.reject_next_push', { supplierId: fornitore.supplierId, conformanceRunId: runId })
  if (capacita.includes('bookings')) await lancia('booking.request', prenota(fornitore))
  // A new booking: seats pushed (availability), a webhook delivered (webhooks), or, for an integration without
  // webhooks, a booking it must pick up by polling (bookings, rules 2026-11-27.4).
  if (capacita.includes('availability') || capacita.includes('webhooks') || capacita.includes('bookings')) await lancia('booking.created', prenota(fornitore))
  if (capacita.includes('webhooks') && fornitori.length > 1) await lancia('booking.created', prenota(fornitori[1]))
  // Seats (contratti-b3 §9.4): a departure of the first supplier is removed, so that a push on it is
  // rejected. Early, so that a loop of rejected pushes has time to show (at least 120 s before the end).
  if (capacita.includes('availability')) await lancia('availability.departure_removed', { supplierId: fornitore.supplierId, conformanceRunId: runId })
  // The 503s after a pause, so that the two kinds of failure do not mix.
  await a(Math.floor(durata / 4))
  await lancia('api.unavailable', { count: protocollo.unavailableCount ?? 3, retryAfter: protocollo.unavailableRetryAfterSeconds ?? 1 })
  // Webhooks of the app (B5): deliveries to YOUR address, marked with this run (contratti-b3 §9.1).
  // Your app must have its sandbox webhook address registered.
  if (capacita.includes('webhooks')) {
    await a(Math.max(75, Math.floor(durata / 4)))
    for (const nome of ['webhook.bad_signature', 'webhook.duplicate', 'webhook.out_of_order']) {
      await lancia(nome, { supplierId: fornitore.supplierId, conformanceRunId: runId })
    }
    if (fornitori.length > 1) await lancia('webhook.multi_supplier', { supplierIds: fornitori.slice(0, 2).map((f) => f.supplierId), conformanceRunId: runId })
  }
  // OAuth (B5): the access token of the first supplier's connection expires now.
  await a(Math.floor(durata / 2))
  await lancia('token.expire_now', { supplierId: fornitore.supplierId })
  // Then the second supplier's connection is revoked (oauth.stops_after_revoke). The gateway keeps a
  // verified token for 30 s, and the sandbox wants at least 90 s more to see that your integration
  // stops: so the revocation comes 150 s before the end, never in the last minute (rules 2026-11-27.2).
  // The app loses that connection; the contract supplier is never touched.
  await a(Math.max(Math.floor(durata / 2) + 10, durata - 150))
  if (fornitori.length > 1) await lancia('connection.revoked', { supplierId: fornitori[1].supplierId })
  await a(durata)
  return { scenari, protocollo, durata }
}

async function attendiFinoA(istante, avviso) {
  let ultimo = 0
  while (Date.now() < istante) {
    const resta = Math.ceil((istante - Date.now()) / 1000)
    if (Date.now() - ultimo > 30000) {
      avviso(`watching your integration… ${resta}s left`)
      ultimo = Date.now()
    }
    await attendi(Math.min(5000, istante - Date.now()))
  }
}
