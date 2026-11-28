import { readFileSync } from 'node:fs'
import { ClientHttp } from './http.js'
import { Sandbox, controllaIndirizzo } from './sandbox.js'
import { eseguiContratto } from './contract/runner.js'
import { eseguiComportamento } from './behaviour.js'
import { contenutoNonVerificato } from './report.js'

export const PACCHETTO = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export const USER_AGENT = `dolocal-conformance/${PACCHETTO.version} (+https://www.dolocal.com/en/developers)`

/** The capabilities an integration can declare (`contratti-b3.md` §4–5). */
export const CAPACITA = ['availability', 'pricing', 'bookings', 'webhooks', 'personal_data']

/**
 * A whole run: contract coverage, then (with `suite: 'full'`) the behaviour
 * of your integration, then the report the sandbox computes and signs.
 * `suite: 'contract'` stops after part 1 and the report it gets is
 * `incomplete` by construction: no behaviour was observed.
 */
export async function esegui({
  base,
  clientId,
  clientSecret,
  suite = 'full',
  capacita = [],
  dichiarazioni = {},
  secondi = 300,
  fornitoreContratto = null,
  prodottiDaPrenotare = {},
  consentiLocale = false,
  avviso = () => {},
  filtro = null,
}) {
  const origine = controllaIndirizzo(base, { consentiLocale })
  if (!/^app-[a-z2-7]{12}$/.test(String(clientId))) throw new Error('--client-id is the sandbox client id of your app: app- followed by twelve characters')
  if (!clientSecret) throw new Error('--client-secret is missing (or set DOLOCAL_SANDBOX_CLIENT_SECRET)')
  const sconosciute = capacita.filter((c) => !CAPACITA.includes(c))
  if (sconosciute.length) throw new Error(`unknown capabilities: ${sconosciute.join(', ')} (known: ${CAPACITA.join(', ')})`)

  const http = new ClientHttp({ base: origine, userAgent: USER_AGENT })
  const sandbox = new Sandbox(http, { clientId, clientSecret })

  const { suppliers } = await sandbox.fornitoriPronti({ avviso })
  const contratto = fornitoreContratto ? suppliers.find((f) => f.key === fornitoreContratto || f.supplierId === fornitoreContratto) : suppliers[suppliers.length - 1]
  if (!contratto) throw new Error(`no ready sandbox supplier ${fornitoreContratto}`)
  avviso(`contract supplier: ${contratto.name} (${contratto.supplierId})`)

  const esecuzione = await sandbox.apriEsecuzione({ capabilities: capacita, client: { name: PACCHETTO.name, version: PACCHETTO.version }, declarations: dichiarazioni })
  avviso(`run ${esecuzione.runId} opened`)

  const parte1 = await eseguiContratto({ http, sandbox, fornitore: contratto, runId: esecuzione.runId, avviso, filtro })
  const falliti = parte1.risultati.filter((r) => r.outcome === 'failed').length
  avviso(`contract: ${parte1.risultati.length - falliti} of ${parte1.risultati.length} checks without failures; ${parte1.copertura.covered}/${parte1.copertura.operations} operations covered`)

  let scenari = []
  if (suite === 'full') {
    const altri = suppliers.filter((f) => f.supplierId !== contratto.supplierId)
    const parte2 = await eseguiComportamento({ sandbox, runId: esecuzione.runId, fornitori: altri.length ? altri : suppliers, secondi, capacita, prodottiDaPrenotare, avviso })
    scenari = parte2.scenari
  }

  const chiusa = await sandbox.chiudiEsecuzione(esecuzione.runId, {
    contract: parte1.risultati.map(({ id, operationId, outcome, detail, evidence }) => ({ id, operationId, outcome, ...(detail ? { detail } : {}), evidence })),
    scenarios: scenari,
  })
  const file = chiusa.report
  return { file, contenuto: contenutoNonVerificato(file), contratto: parte1, runId: esecuzione.runId, publicKey: chiusa.publicKey }
}
