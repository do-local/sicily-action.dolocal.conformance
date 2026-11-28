import { readFileSync } from 'node:fs'

/**
 * The OpenAPI document of the Dolocal Partner API, as vendored in `openapi/`
 * (see `openapi/SOURCE.json` for the commit it was copied from). The suite
 * checks responses against THIS copy: a new version of the package ships a new
 * copy, never a document fetched at run time.
 */
const DOCUMENT_URL = new URL('../../openapi/openapi.json', import.meta.url)

let cached = null
export function documento() {
  if (!cached) cached = JSON.parse(readFileSync(DOCUMENT_URL, 'utf8'))
  return cached
}

/** Follows an internal `$ref` to the node it designates. An unresolvable reference throws. */
export function risolvi(nodo, doc = documento()) {
  let corrente = nodo
  const visti = new Set()
  while (corrente && typeof corrente === 'object' && typeof corrente.$ref === 'string') {
    const riferimento = corrente.$ref
    if (visti.has(riferimento)) throw new Error(`openapi: circular reference ${riferimento}`)
    visti.add(riferimento)
    if (!riferimento.startsWith('#/')) throw new Error(`openapi: external reference not allowed ${riferimento}`)
    corrente = riferimento
      .slice(2)
      .split('/')
      .map((pezzo) => pezzo.replace(/~1/g, '/').replace(/~0/g, '~'))
      .reduce((dove, pezzo) => (dove && typeof dove === 'object' ? dove[pezzo] : undefined), doc)
    if (corrente === undefined) throw new Error(`openapi: reference ${riferimento} leads nowhere`)
  }
  return corrente
}

const METODI = ['get', 'post', 'put', 'patch', 'delete']

/** Every operation: `{ operationId, method, path, scope, responses }`. */
export function operazioni(doc = documento()) {
  const elenco = []
  for (const [percorso, voci] of Object.entries(doc.paths || {})) {
    for (const metodo of METODI) {
      const op = voci[metodo]
      if (!op) continue
      elenco.push({
        operationId: op.operationId,
        method: metodo.toUpperCase(),
        path: percorso,
        scope: op['x-required-scope'] || null,
        responses: op.responses || {},
        oauth: percorso.startsWith('/oauth/') || percorso === '/app/connections',
      })
    }
  }
  return elenco
}

/** The operations the suite must cover: everything but the three OAuth addresses. */
export function operazioniPubbliche(doc = documento()) {
  return operazioni(doc).filter((op) => !op.oauth)
}

export function operazione(operationId, doc = documento()) {
  const op = operazioni(doc).find((o) => o.operationId === operationId)
  if (!op) throw new Error(`openapi: no operation ${operationId}`)
  return op
}

/**
 * The JSON schema of the response `status` of an operation, or `null` when
 * the status is not documented. `undefined` when it is documented without a
 * JSON body.
 */
export function schemaDellaRisposta(operationId, status, doc = documento()) {
  const op = operazione(operationId, doc)
  const voce = op.responses[String(status)] ?? op.responses[`${String(status)[0]}XX`] ?? op.responses.default
  if (!voce) return null
  const risposta = risolvi(voce, doc)
  return risposta?.content?.['application/json']?.schema
}

export function statiDocumentati(operationId, doc = documento()) {
  return Object.keys(operazione(operationId, doc).responses)
}
