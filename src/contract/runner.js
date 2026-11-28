import { CONTROLLI, giornoRoma } from './checks.js'
import { operazioniPubbliche } from './openapi.js'

/** The scopes of the narrowed token used by `scopes.insufficient`. */
const AMBITI_RISTRETTI = ['products:read']

/**
 * Runs part 1 against ONE fake supplier (the «contract supplier», the last
 * one of the space unless chosen). The suite changes that supplier's
 * connection (it narrows its scopes for one check, then restores them): do not
 * point your own integration at that supplier while the suite runs.
 */
export async function eseguiContratto({ http, sandbox, fornitore, runId, avviso = () => {}, filtro = null }) {
  const collegamento = await sandbox.collega(fornitore.supplierId)
  const ambitiPieni = collegamento.connection?.scopes
  const token = collegamento.token.access_token

  const api = ({ token: altro, senzaToken, ...resto }) =>
    http.richiesta({ ...resto, ...(senzaToken ? {} : { auth: { bearer: altro || token } }) })

  const dati = { supplierId: fornitore.supplierId }
  const contesto = { api, dati, runId, sandbox }

  await preparaProdotto(contesto, avviso)
  await preparaPrenotazioni(contesto, sandbox, avviso)

  contesto.revoca = async () => {
    const altro = await sandbox.collega(fornitore.supplierId)
    const revocata = await http.richiesta({
      method: 'POST',
      path: '/oauth/revoke',
      body: new URLSearchParams({ token: altro.token.access_token, token_type_hint: 'access_token' }).toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      auth: sandbox.credenziali,
    })
    return { token: altro.token.access_token, revocata }
  }

  const risultati = []
  for (const c of CONTROLLI) {
    if (filtro && !filtro(c.id)) continue
    const manca = c.serve.find((nome) => !dati[nome])
    if (manca || !dati.productId) {
      risultati.push({ id: c.id, operationId: c.operationId, outcome: 'skipped', detail: `missing fixture: ${manca || 'productId'}${dati.perche?.[manca] ? ` (${dati.perche[manca]})` : ''}`, evidence: [] })
      continue
    }
    if (c.id === 'scopes.insufficient') {
      try {
        const stretto = await sandbox.collega(fornitore.supplierId, AMBITI_RISTRETTI)
        contesto.tokenRistretto = stretto.token.access_token
      } catch (errore) {
        avviso(`could not narrow the scopes of the contract supplier: ${errore.message}`)
      }
    }
    let esito
    try {
      esito = await c.esegui(contesto)
    } catch (errore) {
      esito = { outcome: 'failed', detail: `the check could not run: ${String(errore?.message ?? errore).slice(0, 300)}`, evidence: [] }
    }
    if (c.id === 'scopes.insufficient' && contesto.tokenRistretto) {
      // Restore the scopes the connection had before.
      await sandbox.collega(fornitore.supplierId, ambitiPieni).catch((errore) => avviso(`could not restore the scopes of the contract supplier: ${errore.message}`))
    }
    risultati.push({ id: c.id, operationId: c.operationId, ...esito })
  }
  return { risultati, copertura: copertura(risultati) }
}

/** A product of the contract supplier with a departure that has seats. */
async function preparaProdotto(c, avviso) {
  const elenco = await c.api({ path: '/v1/products' })
  const prodotti = elenco.body?.data?.products || []
  for (const p of prodotti.slice(0, 15)) {
    const r = await c.api({ path: `/v1/products/${encodeURIComponent(p.productId)}/availabilities`, query: { fromDateTime: giornoRoma(1), toDateTime: giornoRoma(14) } })
    const partenza = (r.body?.data?.availabilities || []).find((a) => !a.closed && a.capacityType !== 'UNLIMITED' && a.vacancies >= 2)
    if (partenza) {
      c.dati.productId = p.productId
      c.dati.partenza = partenza
      return
    }
  }
  avviso('no product of the contract supplier has a departure with seats in the next two weeks: most checks will be skipped')
}

/** Bookings made by the sandbox's scenarios: one confirmed, two requests (to confirm and to reject). */
async function preparaPrenotazioni(c, sandbox, avviso) {
  c.dati.perche = {}
  const prova = async (nome, parametri, campo) => {
    try {
      const esecuzione = await sandbox.scenario(nome, { supplierId: c.dati.supplierId, ...parametri })
      const ref = esecuzione.result?.bookingReference
      if (ref) c.dati[campo] = ref
      else c.dati.perche[campo] = `scenario ${nome} returned no bookingReference`
    } catch (errore) {
      c.dati.perche[campo] = errore.message
      avviso(errore.message)
    }
  }
  const p0 = c.dati.partenza
  await prova('booking.created', p0 ? { productId: c.dati.productId, dateTime: p0.dateTime } : {}, 'prenotazione')
  await prova('booking.request', {}, 'richiestaDaConfermare')
  await prova('booking.request', {}, 'richiestaDaRifiutare')
}

/** Which public operations the results touched. */
export function copertura(risultati) {
  const toccate = new Set(risultati.filter((r) => r.outcome !== 'skipped').map((r) => r.operationId))
  for (const r of risultati) for (const e of r.evidence || []) toccate.add(`${e.method} ${e.path}`)
  const tutte = operazioniPubbliche()
  const coperte = tutte.filter((op) => toccate.has(op.operationId))
  return { operations: tutte.length, covered: coperte.length, missing: tutte.filter((op) => !toccate.has(op.operationId)).map((op) => op.operationId) }
}
