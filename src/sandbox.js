import { setTimeout as attendi } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { secondiDiRetryAfter } from './http.js'

/** The sandbox hosts the suite accepts without `--allow-local`. */
export const HOST_SANDBOX = new Set(['ext-sandbox.dolocal.dev'])
const HOST_LOCALI = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9.-]+\.localhost|[a-z0-9.-]+\.test)$/i

/**
 * The suite writes (it pushes availability, saves seasons, confirms bookings):
 * it must never run against production. Only the sandbox host, or a local
 * address when `consentiLocale` is set.
 */
export function controllaIndirizzo(base, { consentiLocale = false } = {}) {
  let url
  try {
    url = new URL(base)
  } catch {
    throw new Error(`--base-url is not a URL: ${base}`)
  }
  if (url.pathname !== '/' && url.pathname !== '') throw new Error('--base-url is the host only, without a path (for example https://ext-sandbox.dolocal.dev)')
  if (HOST_SANDBOX.has(url.hostname) && url.protocol === 'https:') return url.origin
  if (consentiLocale && HOST_LOCALI.test(url.hostname)) return url.origin
  throw new Error(`${url.hostname} is not the Dolocal sandbox. The suite only runs against https://ext-sandbox.dolocal.dev${consentiLocale ? ' or a local address' : ''}.`)
}

export class ErroreSandbox extends Error {
  constructor(messaggio, risposta) {
    super(messaggio)
    this.name = 'ErroreSandbox'
    this.status = risposta?.status
    this.errorCode = risposta?.body?.errorCode
  }
}

const descrivi = (r) => `${r.method} ${r.path} answered ${r.status}${r.body?.errorCode ? ` ${r.body.errorCode}` : ''}${r.body?.errorMessage ? `: ${String(r.body.errorMessage).slice(0, 200)}` : ''}`

/** The sandbox's own controls (`/sandbox/v1/*`), with the app's credentials (Basic). */
export class Sandbox {
  constructor(http, { clientId, clientSecret }) {
    this.http = http
    this.credenziali = { basic: [clientId, clientSecret] }
  }

  async chiama(opzioni, { tentativi = 4 } = {}) {
    for (let giro = 0; ; giro++) {
      const r = await this.http.richiesta({ ...opzioni, auth: this.credenziali })
      if ((r.status === 429 || r.status === 503) && giro < tentativi) {
        await attendi(1000 * Math.min(60, secondiDiRetryAfter(r.headers) ?? 2 ** giro))
        continue
      }
      return r
    }
  }

  /** The space of the app, waiting (up to `attesaMs`) until its fake suppliers are ready. */
  async fornitoriPronti({ attesaMs = 6 * 60 * 1000, avviso = () => {} } = {}) {
    const fine = Date.now() + attesaMs
    let detto = false
    for (;;) {
      const r = await this.chiama({ method: 'GET', path: '/sandbox/v1/suppliers' })
      if (r.status !== 200) throw new ErroreSandbox(`The sandbox did not list your suppliers: ${descrivi(r)}`, r)
      const pronti = (r.body?.suppliers || []).filter((f) => f.ready && f.supplierId)
      if (r.body?.space?.status === 'pronto' && !r.body?.space?.job && pronti.length) return { space: r.body.space, suppliers: pronti }
      if (r.body?.space?.status === 'guasto') throw new ErroreSandbox('Your sandbox space is broken. Reset it from the sandbox page and try again.', r)
      if (Date.now() > fine) throw new ErroreSandbox('Your sandbox space is still being prepared. Try again in a few minutes.', r)
      if (!detto) avviso('Your sandbox suppliers are being prepared; waiting…')
      detto = true
      await attendi(5000)
    }
  }

  /** A connection with a fake supplier and a new access token for it (`dlo_sbx_…` only). */
  async collega(supplierId, scopes) {
    const r = await this.chiama({ method: 'POST', path: '/sandbox/v1/connections', json: { supplierId, ...(scopes ? { scopes } : {}) } })
    if (r.status !== 200 && r.status !== 201) throw new ErroreSandbox(`The sandbox did not connect the supplier: ${descrivi(r)}`, r)
    const token = r.body?.token
    if (!token || !/^dlo_sbx_/.test(token.access_token || '') || !/^dlr_sbx_/.test(token.refresh_token || '')) {
      throw new ErroreSandbox('The sandbox answered with a token that is not a sandbox token. Stopping: the suite only runs in the sandbox.', r)
    }
    return { connection: r.body.connection, token, requestId: r.requestId }
  }

  /** Runs a scenario and waits for its outcome. */
  async scenario(nome, parametri = {}, { chiave = randomUUID(), attesaMs = 60000 } = {}) {
    const fine = Date.now() + attesaMs
    let r = await this.chiama({ method: 'POST', path: `/sandbox/v1/scenarios/${encodeURIComponent(nome)}`, json: parametri, headers: { 'Idempotency-Key': chiave } })
    for (;;) {
      if (r.status >= 400 || !r.body?.runId) throw new ErroreSandbox(`Scenario ${nome}: ${descrivi(r)}`, r)
      const esecuzione = r.body
      if (esecuzione.status === 'done') return { ...esecuzione, requestId: r.requestId }
      if (esecuzione.status === 'failed') throw new ErroreSandbox(`Scenario ${nome} failed: ${esecuzione.error?.errorCode ?? ''} ${esecuzione.error?.message ?? ''}`.trim(), r)
      if (Date.now() > fine) throw new ErroreSandbox(`Scenario ${nome} did not finish in time`, r)
      await attendi(1000)
      // The OAuth scenarios (sor_…) are read again by repeating the request with the same key.
      r = String(esecuzione.runId).startsWith('sor_')
        ? await this.chiama({ method: 'POST', path: `/sandbox/v1/scenarios/${encodeURIComponent(nome)}`, json: parametri, headers: { 'Idempotency-Key': chiave } })
        : await this.chiama({ method: 'GET', path: `/sandbox/v1/scenarios/runs/${encodeURIComponent(esecuzione.runId)}` })
    }
  }

  /* ── Conformance runs (the sandbox computes and signs the report) ────── */

  async apriEsecuzione({ capabilities, client, declarations }) {
    const r = await this.chiama({ method: 'POST', path: '/sandbox/v1/conformance/runs', json: { capabilities, client, declarations } })
    if (r.status !== 201 && r.status !== 200) throw new ErroreSandbox(`The sandbox did not open a conformance run: ${descrivi(r)}`, r)
    return r.body
  }

  async iniziaComportamento(runId) {
    const r = await this.chiama({ method: 'POST', path: `/sandbox/v1/conformance/runs/${encodeURIComponent(runId)}/behaviour`, json: {} })
    if (r.status !== 200) throw new ErroreSandbox(`The sandbox did not start the behaviour phase: ${descrivi(r)}`, r)
    return r.body
  }

  async chiudiEsecuzione(runId, { contract, scenarios }) {
    const r = await this.chiama({ method: 'POST', path: `/sandbox/v1/conformance/runs/${encodeURIComponent(runId)}/report`, json: { contract, scenarios } })
    if (r.status !== 200) throw new ErroreSandbox(`The sandbox did not issue the report: ${descrivi(r)}`, r)
    return r.body
  }

  async rapporto(runId) {
    const r = await this.chiama({ method: 'GET', path: `/sandbox/v1/conformance/runs/${encodeURIComponent(runId)}/report` })
    if (r.status !== 200) throw new ErroreSandbox(`The sandbox did not return the report: ${descrivi(r)}`, r)
    return r.body
  }
}
