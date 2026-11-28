import { parseArgs } from 'node:util'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { esegui, CAPACITA, PACCHETTO, USER_AGENT } from './run.js'
import { contenutoNonVerificato, scadenza, verificaRapporto, VALIDITA_GIORNI, MASSIMO_BYTE } from './report.js'
import { paginaDelRapporto } from './html.js'

const AIUTO = `dolocal-conformance ${PACCHETTO.version} — conformance suite for apps on the Dolocal Partner API

Usage:
  dolocal-conformance run --client-id app-xxxxxxxxxxxx [options]
  dolocal-conformance verify <report.json> --public-key <key> [--app-id app_xxxxxxxxxxxx] [--at <instant>]
  dolocal-conformance show <report.json>
  dolocal-conformance submit <report.json> --app-id app_xxxxxxxxxxxx

run:
  --client-id <id>          sandbox client id of your app (or DOLOCAL_SANDBOX_CLIENT_ID)
  --client-secret <secret>  sandbox client secret (prefer DOLOCAL_SANDBOX_CLIENT_SECRET)
  --suite full|contract     full (default): contract coverage, then the behaviour of
                            your integration, which must be running against the sandbox;
                            contract: only part 1 (the report is always "incomplete")
  --capabilities <list>     what your integration does: ${CAPACITA.join(', ')}
  --declare <file.json>     declarations for the checks that cannot be measured
  --behaviour-seconds <n>   how long the sandbox watches your integration (default 300)
  --contract-supplier <key> which fake supplier part 1 uses (default: the last one).
                            Part 1 changes that supplier's connection: keep your own
                            integration on the other suppliers while it runs.
  --booking-product <list>  supplierId=productId,…: the product the booking scenarios of the
                            behaviour phase book on, for each supplier (default: the sandbox picks)
  --out <dir>               where to write the report (default ./conformance-report)
  --base-url <url>          default https://ext-sandbox.dolocal.dev
  --allow-local             accept a local base URL (development of the suite)
  --only <prefix,...>       run only the contract checks whose id starts with these

Exit codes: 0 passed, 1 failed, 2 incomplete, 3 the run could not complete.
With --suite contract: 0 when no contract check failed, 1 otherwise.

The suite only runs against the Dolocal sandbox and never prints your secret.
`

const opzioniComuni = {
  help: { type: 'boolean', short: 'h' },
  'client-id': { type: 'string' },
  'client-secret': { type: 'string' },
  suite: { type: 'string', default: 'full' },
  capabilities: { type: 'string', default: '' },
  declare: { type: 'string' },
  'behaviour-seconds': { type: 'string', default: '300' },
  'contract-supplier': { type: 'string' },
  'booking-product': { type: 'string' },
  out: { type: 'string', default: 'conformance-report' },
  'base-url': { type: 'string', default: 'https://ext-sandbox.dolocal.dev' },
  'allow-local': { type: 'boolean', default: false },
  only: { type: 'string' },
  'public-key': { type: 'string', multiple: true },
  'app-id': { type: 'string' },
  'portal-api': { type: 'string', default: 'https://api.dolocal.com' },
  token: { type: 'string' },
  at: { type: 'string' },
}

const scrivi = (testo) => process.stderr.write(`${testo}\n`)

export async function principale(argv = process.argv.slice(2)) {
  let a
  try {
    a = parseArgs({ args: argv, options: opzioniComuni, allowPositionals: true })
  } catch (errore) {
    scrivi(errore.message)
    scrivi(AIUTO)
    return 3
  }
  const [comando, ...posizionali] = a.positionals
  if (a.values.help || !comando) {
    process.stdout.write(AIUTO)
    return comando ? 0 : 3
  }
  try {
    if (comando === 'run') return await run(a.values)
    if (comando === 'verify') return verify(posizionali[0], a.values)
    if (comando === 'show') return show(posizionali[0])
    if (comando === 'submit') return await submit(posizionali[0], a.values)
    scrivi(`unknown command ${comando}`)
    return 3
  } catch (errore) {
    scrivi(`error: ${errore.message}`)
    return 3
  }
}

async function run(v) {
  const clientId = v['client-id'] || process.env.DOLOCAL_SANDBOX_CLIENT_ID
  const clientSecret = v['client-secret'] || process.env.DOLOCAL_SANDBOX_CLIENT_SECRET
  if (!['full', 'contract'].includes(v.suite)) throw new Error('--suite is full or contract')
  const capacita = v.capabilities.split(/[\s,]+/).filter(Boolean)
  const dichiarazioni = v.declare ? JSON.parse(readFileSync(v.declare, 'utf8')) : {}
  const prefissi = v.only ? v.only.split(',').map((s) => s.trim()).filter(Boolean) : null
  scrivi(`${USER_AGENT}: suite ${v.suite} for ${clientId}`)
  const esito = await esegui({
    base: v['base-url'],
    clientId,
    clientSecret,
    suite: v.suite,
    capacita,
    dichiarazioni,
    secondi: Number(v['behaviour-seconds']),
    fornitoreContratto: v['contract-supplier'] || null,
    prodottiDaPrenotare: Object.fromEntries(
      String(v['booking-product'] || '')
        .split(',')
        .map((x) => x.trim().split('='))
        .filter((x) => x.length === 2 && x[0] && x[1])
    ),
    consentiLocale: v['allow-local'],
    avviso: (t) => scrivi(`  ${t}`),
    filtro: prefissi ? (id) => prefissi.some((p) => id.startsWith(p)) : null,
  })
  const cartella = resolve(v.out)
  mkdirSync(cartella, { recursive: true })
  const nome = `${esito.contenuto?.reportId || esito.runId}.dolocal-conformance.json`
  writeFileSync(join(cartella, nome), `${JSON.stringify(esito.file, null, 2)}\n`)
  writeFileSync(join(cartella, `${esito.contenuto?.reportId || esito.runId}.html`), paginaDelRapporto(esito.contenuto || {}))
  const r = esito.contenuto || {}
  const s = r.summary || {}
  scrivi(`\nverdict: ${r.verdict}  (mandatory checks: ${s.passed ?? 0} of ${s.mandatory ?? 0} passed, ${s.failed ?? 0} failed, ${s.pending ?? 0} not measured yet, ${s.notObserved ?? 0} not observed)`)
  for (const c of (r.checks || []).filter((x) => x.outcome === 'failed')) scrivi(`  FAILED ${c.id}: ${c.detail || ''}`)
  for (const c of esito.contratto.risultati.filter((x) => x.outcome === 'failed')) scrivi(`  contract FAILED ${c.id}: ${c.detail || ''}`)
  scrivi(`report: ${join(cartella, nome)}`)
  if (v.suite === 'contract') return esito.contratto.risultati.some((x) => x.outcome === 'failed') ? 1 : 0
  return r.verdict === 'passed' ? 0 : r.verdict === 'failed' ? 1 : 2
}

function leggiFile(percorso) {
  if (!percorso) throw new Error('which report file?')
  return JSON.parse(readFileSync(percorso, 'utf8'))
}

function verify(percorso, v) {
  const file = leggiFile(percorso)
  const chiavi = (v['public-key'] || []).flatMap((k) => (k.startsWith('{') || k.endsWith('.json') ? leggiChiavi(k) : [k]))
  if (!chiavi.length) throw new Error('--public-key is the sandbox public key (base64url, 32 bytes)')
  // The reasons are the developer portal's (contratti-b4 §4.1): format, too_large, unknown_key,
  // signature, other_app, environment, expired, future. Only "rules" is not checked here: which
  // rule versions the portal accepts is its configuration.
  const no = (reason, testo) => {
    process.stdout.write(`invalid: ${reason}${testo ? ` (${testo})` : ''}\n`)
    return 1
  }
  if (typeof file?.jws === 'string' && Buffer.byteLength(file.jws, 'utf8') > MASSIMO_BYTE) return no('too_large', 'more than 512 KB')
  const esito = verificaRapporto(file, chiavi)
  if (!esito.valid) return no(esito.reason)
  if (esito.report.issuer !== 'dolocal-sandbox' || esito.report.environment !== 'sandbox') return no('environment', 'not issued by the Dolocal sandbox')
  if (v['app-id'] && esito.report.appId !== v['app-id']) return no('other_app', `the report is for ${esito.report.appId}, not ${v['app-id']}`)
  const adesso = v.at ? Date.parse(v.at) : Date.now()
  if (!Number.isFinite(adesso)) throw new Error('--at is an ISO 8601 instant')
  const quando = scadenza(esito.report.issuedAt, adesso)
  if (quando.state !== 'valid') return no(quando.state === 'future' ? 'future' : 'expired', quando.state === 'future' ? 'dated in the future' : `older than ${VALIDITA_GIORNI} days`)
  process.stdout.write(`valid until ${quando.expiresAt.slice(0, 10)}: ${esito.report.reportId} for ${esito.report.appId}, verdict ${esito.report.verdict}, signed by ${esito.kid} at ${esito.report.issuedAt}\n`)
  return 0
}

function leggiChiavi(sorgente) {
  const testo = sorgente.startsWith('{') ? sorgente : readFileSync(sorgente, 'utf8')
  const dati = JSON.parse(testo)
  return [dati.x, ...(dati.keys || []).map((k) => k.x)].filter(Boolean)
}

function show(percorso) {
  const contenuto = contenutoNonVerificato(leggiFile(percorso))
  if (!contenuto) throw new Error('not a conformance report')
  process.stdout.write(`${JSON.stringify(contenuto, null, 2)}\n(not verified: use "verify" to check the signature)\n`)
  return 0
}

/**
 * Sends a report to the developer portal, which checks the signature and
 * attaches it to the app. The token is a developer token of the
 * `dolocal-developers` realm (DOLOCAL_DEVELOPER_TOKEN).
 */
async function submit(percorso, v) {
  const file = leggiFile(percorso)
  const appId = v['app-id']
  if (!/^app_[a-z2-7]{12}$/.test(String(appId))) throw new Error('--app-id is the id of your app in the portal: app_ followed by twelve characters')
  const token = v.token || process.env.DOLOCAL_DEVELOPER_TOKEN
  if (!token) throw new Error('set DOLOCAL_DEVELOPER_TOKEN to a developer token, or upload the file from the portal page "Conformance"')
  const base = new URL(v['portal-api'])
  if (base.protocol !== 'https:' && !v['allow-local']) throw new Error('--portal-api must be https')
  const r = await fetch(new URL(`/developer/apps/${encodeURIComponent(appId)}/conformance-reports`, base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT },
    // The portal takes the compact JWS itself (contratti-b4 §4.3).
    body: JSON.stringify({ report: file.jws }),
  })
  const testo = await r.text()
  if (r.status !== 201 && r.status !== 200) {
    process.stdout.write(`the portal refused the report (${r.status}): ${testo.slice(0, 300)}\n`)
    return 1
  }
  process.stdout.write(`attached to ${appId}: ${testo.slice(0, 300)}\n`)
  return 0
}
