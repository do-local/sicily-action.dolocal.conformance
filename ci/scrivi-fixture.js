// Writes the shared test fixtures (a TEST seed, never the sandbox's): a valid report,
// a tampered one, one of another app, one signed by an unknown key.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chiaveDiFirmaDa, firma, FORMATO } from '../src/report.js'

const cartella = process.argv[2]
if (!cartella) throw new Error('usage: node ci/scrivi-fixture.js <dir>')
mkdirSync(cartella, { recursive: true })
const seme = Buffer.alloc(32, 42).toString('base64url')
const chiave = chiaveDiFirmaDa(seme)
const altra = chiaveDiFirmaDa(Buffer.alloc(32, 43).toString('base64url'))
const base = {
  format: FORMATO, reportId: 'rpt_fixturefixture00', runId: 'crun_fixturefixture00', issuer: 'dolocal-sandbox', environment: 'sandbox',
  appId: 'app_abcdefgh2345', clientId: 'app-abcdefgh2345', startedAt: '2026-11-26T18:00:00.000Z', behaviourFrom: '2026-11-26T18:02:00.000Z',
  behaviourTo: '2026-11-26T18:05:00.000Z', issuedAt: '2026-11-26T18:05:04.000Z', rules: '2026-11-26.1',
  client: { name: '@dolocal/partner-api-conformance', version: '0.1.0' }, capabilities: ['bookings'], verdict: 'incomplete',
  summary: { mandatory: 2, passed: 1, failed: 0, notObserved: 0, pending: 1 },
  checks: [
    { id: 'robustness.retry_after', capability: 'robustness', mandatory: true, basis: 'verified', outcome: 'passed', detail: 'fixture', evidence: ['req_aaaaaaaaaaaaaaaa'] },
    { id: 'oauth.pkce_state', capability: 'oauth', mandatory: true, basis: 'pending', outcome: 'pending', detail: 'fixture', evidence: [] },
  ],
  contract: { basis: 'client_reported', operations: 28, passed: 50, failed: 0, skipped: 0, corroborated: 60, mismatched: 0, missing: 2, results: [] },
}
const scrivi = (n, o) => writeFileSync(join(cartella, n), `${JSON.stringify(o, null, 2)}\n`)
const valido = firma(base, chiave)
scrivi('valido.dolocal-conformance.json', valido)
const [h, , s] = valido.jws.split('.')
scrivi('manomesso.dolocal-conformance.json', { ...valido, jws: `${h}.${Buffer.from(JSON.stringify({ ...base, verdict: 'passed' })).toString('base64url')}.${s}` })
scrivi('altra-app.dolocal-conformance.json', firma({ ...base, appId: 'app_zzzzyyyy2345', clientId: 'app-zzzzyyyy2345' }, chiave))
scrivi('kid-sconosciuto.dolocal-conformance.json', firma(base, altra))
scrivi('chiave-pubblica.json', { kid: chiave.kid, x: chiave.x, spki: chiave.spki, semeDiProva: seme, nota: 'TEST key for the fixtures only. The sandbox key is a secret of the sandbox config.' })
console.log(`fixtures in ${cartella}: ${chiave.kid}`)
