import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { controllaIndirizzo } from '../src/sandbox.js'
import { verificaRapporto, chiaveDiFirmaDa, firma, contenutoNonVerificato } from '../src/report.js'
import { CONTROLLI, giornoRoma, scartoRoma, prossimoCambioDellOra, problemi } from '../src/contract/checks.js'
import { documento, operazioniPubbliche } from '../src/contract/openapi.js'
import { convalida } from '../src/contract/validate.js'
import { paginaDelRapporto } from '../src/html.js'
import { principale } from '../src/cli.js'

const fixture = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'))

test('the suite only runs against the sandbox', () => {
  assert.equal(controllaIndirizzo('https://ext-sandbox.dolocal.dev'), 'https://ext-sandbox.dolocal.dev')
  for (const u of ['https://ext.dolocal.com', 'https://ext.dolocal.dev', 'http://ext-sandbox.dolocal.dev', 'https://ext-sandbox.dolocal.dev.evil.example', 'https://api.dolocal.com']) {
    assert.throws(() => controllaIndirizzo(u), /not the Dolocal sandbox/, u)
  }
  assert.throws(() => controllaIndirizzo('http://127.0.0.1:13000'), /not the Dolocal sandbox/)
  assert.equal(controllaIndirizzo('http://127.0.0.1:13000', { consentiLocale: true }), 'http://127.0.0.1:13000')
  assert.throws(() => controllaIndirizzo('https://ext-sandbox.dolocal.dev/v1'), /host only/)
})

test('a report signed by the sandbox verifies; tampered, unknown key: refused', () => {
  const { x } = fixture('chiave-pubblica.json')
  const buono = verificaRapporto(fixture('valido.dolocal-conformance.json'), [x])
  assert.equal(buono.valid, true)
  assert.equal(buono.report.appId, 'app_abcdefgh2345')
  assert.deepEqual(verificaRapporto(fixture('manomesso.dolocal-conformance.json'), [x]), { valid: false, reason: 'signature' })
  assert.deepEqual(verificaRapporto(fixture('kid-sconosciuto.dolocal-conformance.json'), [x]), { valid: false, reason: 'unknown_key' })
  assert.equal(verificaRapporto(fixture('altra-app.dolocal-conformance.json'), [x]).report.appId, 'app_zzzzyyyy2345')
  assert.equal(verificaRapporto({ format: 'x' }, [x]).valid, false)
})

test('the CLI verify command: exit 0 for the valid one, 1 for the tampered one and for another app', async () => {
  const { x } = fixture('chiave-pubblica.json')
  const dir = new URL('./fixtures/', import.meta.url).pathname
  const scrivi = process.stdout.write.bind(process.stdout)
  process.stdout.write = () => true
  try {
    assert.equal(await principale(['verify', join(dir, 'valido.dolocal-conformance.json'), '--public-key', x, '--at', '2026-12-01T00:00:00Z']), 0)
    // Past the 90 days the portal would refuse it.
    assert.equal(await principale(['verify', join(dir, 'valido.dolocal-conformance.json'), '--public-key', x, '--at', '2027-03-01T00:00:00Z']), 1)
    assert.equal(await principale(['verify', join(dir, 'manomesso.dolocal-conformance.json'), '--public-key', x]), 1)
    assert.equal(await principale(['verify', join(dir, 'altra-app.dolocal-conformance.json'), '--public-key', x, '--app-id', 'app_abcdefgh2345']), 1)
  } finally {
    process.stdout.write = scrivi
  }
})

test('signing here gives the same bytes as the sandbox (deterministic Ed25519)', () => {
  const { semeDiProva } = fixture('chiave-pubblica.json')
  const v = fixture('valido.dolocal-conformance.json')
  assert.deepEqual(firma(contenutoNonVerificato(v), chiaveDiFirmaDa(semeDiProva)), v)
})

test('the vendored OpenAPI is the copy named in SOURCE.json, and equals the site copy when DOLOCAL_WEB_OPENAPI names it', () => {
  const sorgente = JSON.parse(readFileSync(new URL('../openapi/SOURCE.json', import.meta.url), 'utf8'))
  const byte = readFileSync(new URL('../openapi/openapi.json', import.meta.url))
  assert.equal(createHash('sha256').update(byte).digest('hex'), sorgente.sha256)
  // DOLOCAL_WEB_OPENAPI: the site's copy on its main branch (ci/controlla-openapi.sh sets it).
  const sito = process.env.DOLOCAL_WEB_OPENAPI
  if (sito && existsSync(sito)) {
    const altra = readFileSync(sito)
    assert.equal(createHash('sha256').update(altra).digest('hex'), sorgente.sha256, 'the site OpenAPI changed: vendor the new copy (openapi/) and update SOURCE.json')
  }
})

test('every public operation is covered by at least one contract check', () => {
  const coperte = new Set(CONTROLLI.map((c) => c.operationId))
  const mancano = operazioniPubbliche().filter((op) => !coperte.has(op.operationId)).map((op) => op.operationId)
  assert.deepEqual(mancano, [])
  assert.equal(operazioniPubbliche().length, 28)
  assert.equal(new Set(CONTROLLI.map((c) => c.id)).size, CONTROLLI.length)
})

test('the validator reads every schema of the document (no keyword it does not understand) and every example is valid', () => {
  const doc = documento()
  const problemiTrovati = []
  for (const [nome, schema] of Object.entries(doc.components.schemas)) {
    if (schema.example !== undefined) problemiTrovati.push(...convalida(schema.example, schema, doc).map((p) => `${nome}: ${p}`))
    problemiTrovati.push(...convalida({}, schema, doc).filter((p) => p.includes('cannot read')).map((p) => `${nome}: ${p}`))
  }
  assert.deepEqual(problemiTrovati, [])
})

test('an answer: status, documented status, schema, error code', () => {
  const ok = { status: 401, headers: { 'content-type': 'application/json' }, body: { errorCode: 'AUTHORIZATION_FAILURE', errorMessage: 'x' }, requestId: 'req_x' }
  assert.deepEqual(problemi(ok, 'getAccount', 401, { errorCode: 'AUTHORIZATION_FAILURE' }), [])
  assert.match(problemi({ ...ok, status: 418 }, 'getAccount', 401).join(), /not documented/)
  assert.match(problemi({ ...ok, body: { errorCode: 'NOPE' } }, 'getAccount', 401).join(), /errorMessage/)
  assert.match(problemi({ ...ok, requestId: null }, 'getAccount', 401).join(), /X-Request-Id/)
})

test('dates in Rome: tomorrow, the offset, the next clock change', () => {
  assert.equal(scartoRoma(Date.UTC(2027, 0, 15, 12)), '+01:00')
  assert.equal(scartoRoma(Date.UTC(2027, 6, 15, 12)), '+02:00')
  assert.equal(prossimoCambioDellOra('2026-11-27'), '2027-03-28')
  assert.equal(prossimoCambioDellOra('2027-04-01'), '2027-10-31')
  assert.equal(giornoRoma(0, Date.UTC(2026, 10, 26, 23, 30)), '2026-11-27')
})

test('the readable copy escapes what it shows', () => {
  const html = paginaDelRapporto({ reportId: '<x>', verdict: 'passed', checks: [{ id: 'a', detail: '<script>alert(1)</script>', outcome: 'failed', evidence: [] }], contract: { results: [] } })
  assert.ok(!html.includes('<script>alert'))
  assert.ok(html.includes('&lt;script&gt;'))
})

test('package guards: private until the owner decides, no internal paths in what ships', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.private, true)
  for (const f of ['src/cli.js', 'src/run.js', 'src/sandbox.js', 'src/contract/checks.js', 'src/contract/runner.js', 'src/behaviour.js', 'README.md']) {
    const t = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
    assert.ok(!/\/Users\/|dolocal-locale|antoninotesta|gotrens/.test(t), `${f} names an internal path`)
  }
})

test('90 days of validity from issuedAt; a report dated in the future is refused', async () => {
  const { scadenza } = await import('../src/report.js')
  const t = Date.parse('2026-11-26T18:05:04.000Z')
  assert.equal(scadenza('2026-11-26T18:05:04.000Z', t + 89 * 86400000).state, 'valid')
  assert.equal(scadenza('2026-11-26T18:05:04.000Z', t + 90 * 86400000).state, 'expired')
  assert.equal(scadenza('2026-11-26T18:05:04.000Z', t - 10 * 60000).state, 'future')
  assert.equal(scadenza('2026-11-26T18:05:04.000Z', t).expiresAt, '2027-02-24T18:05:04.000Z')
})

test('verify names its refusals as the developer portal does', async () => {
  const { x } = fixture('chiave-pubblica.json')
  const dir = new URL('./fixtures/', import.meta.url).pathname
  const righe = []
  const scrivi = process.stdout.write.bind(process.stdout)
  process.stdout.write = (t) => (righe.push(String(t)), true)
  try {
    await principale(['verify', join(dir, 'manomesso.dolocal-conformance.json'), '--public-key', x, '--at', '2026-12-01T00:00:00Z'])
    await principale(['verify', join(dir, 'kid-sconosciuto.dolocal-conformance.json'), '--public-key', x, '--at', '2026-12-01T00:00:00Z'])
    await principale(['verify', join(dir, 'altra-app.dolocal-conformance.json'), '--public-key', x, '--app-id', 'app_abcdefgh2345', '--at', '2026-12-01T00:00:00Z'])
    await principale(['verify', join(dir, 'valido.dolocal-conformance.json'), '--public-key', x, '--at', '2027-03-01T00:00:00Z'])
    await principale(['verify', join(dir, 'valido.dolocal-conformance.json'), '--public-key', x, '--at', '2026-11-01T00:00:00Z'])
  } finally {
    process.stdout.write = scrivi
  }
  assert.deepEqual(righe.map((r) => r.split(/[ \n]/)[1]), ['signature', 'unknown_key', 'other_app', 'expired', 'future'])
})
