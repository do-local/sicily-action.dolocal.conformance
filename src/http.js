import { setTimeout as attendi } from 'node:timers/promises'

/**
 * A small HTTP client for the suite. It:
 *  - sends a User-Agent of its own (`dolocal-conformance/<version>`), so the
 *    sandbox can tell the suite's calls from the app's;
 *  - spaces its requests (`intervalloMs`, 250 ms by default) and never sends
 *    two at once, to stay well under the per-connection limits;
 *  - keeps the `X-Request-Id` of every answer, which the report cites;
 *  - never writes credentials anywhere: `Authorization` is not recorded.
 */
export class ClientHttp {
  constructor({ base, userAgent, intervalloMs = 250, timeoutMs = 30000, registro = () => {} }) {
    this.base = base.replace(/\/+$/, '')
    this.userAgent = userAgent
    this.intervalloMs = intervalloMs
    this.timeoutMs = timeoutMs
    this.registro = registro
    this.ultima = 0
    this.coda = Promise.resolve()
  }

  /**
   * `{ method, path, query, headers, json, body, auth }` → `{ status, headers, body, text, requestId, ms }`.
   * `auth` is `{ bearer }` or `{ basic: [user, password] }`. `body` is sent as is.
   */
  richiesta(opzioni) {
    const lavoro = this.coda.then(() => this.esegui(opzioni))
    this.coda = lavoro.catch(() => {})
    return lavoro
  }

  async esegui({ method = 'GET', path, query, headers = {}, json, body, auth }) {
    const adesso = Date.now()
    const attesa = this.ultima + this.intervalloMs - adesso
    if (attesa > 0) await attendi(attesa)
    const url = new URL(this.base + path)
    for (const [nome, valore] of Object.entries(query || {})) {
      if (valore === undefined || valore === null) continue
      for (const v of Array.isArray(valore) ? valore : [valore]) url.searchParams.append(nome, String(v))
    }
    const intestazioni = { 'User-Agent': this.userAgent, Accept: 'application/json', ...headers }
    if (auth?.bearer) intestazioni.Authorization = `Bearer ${auth.bearer}`
    if (auth?.basic) intestazioni.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(auth.basic[0])}:${encodeURIComponent(auth.basic[1])}`).toString('base64')}`
    let corpo = body
    if (json !== undefined) {
      corpo = JSON.stringify(json)
      if (!Object.keys(intestazioni).some((n) => n.toLowerCase() === 'content-type')) intestazioni['Content-Type'] = 'application/json'
    }
    const inizio = Date.now()
    this.ultima = inizio
    let risposta
    try {
      risposta = await fetch(url, { method, headers: intestazioni, body: corpo, redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) })
    } catch (errore) {
      const esito = { status: 0, headers: {}, body: null, text: '', requestId: null, ms: Date.now() - inizio, error: String(errore?.message ?? errore) }
      this.registro({ method, path: url.pathname, status: 0 })
      return esito
    }
    const text = await risposta.text()
    let parsed = null
    if ((risposta.headers.get('content-type') || '').includes('json') && text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = undefined
      }
    }
    const esito = {
      status: risposta.status,
      headers: Object.fromEntries(risposta.headers.entries()),
      body: parsed,
      text,
      requestId: risposta.headers.get('x-request-id'),
      ms: Date.now() - inizio,
      method,
      path: url.pathname,
    }
    this.registro({ method, path: url.pathname, status: esito.status, requestId: esito.requestId })
    return esito
  }
}

/** A Retry-After header in seconds, or `null`. */
export function secondiDiRetryAfter(intestazioni) {
  const v = intestazioni?.['retry-after']
  if (v === undefined) return null
  const n = Number(v)
  if (Number.isFinite(n) && n >= 0) return n
  const quando = Date.parse(v)
  return Number.isNaN(quando) ? null : Math.max(0, Math.ceil((quando - Date.now()) / 1000))
}
