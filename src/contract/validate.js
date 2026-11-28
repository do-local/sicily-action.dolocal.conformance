/**
 * Does a value respect a schema? Only the part of JSON Schema that the Dolocal
 * OpenAPI document uses, written by hand (no dependencies). Ported from the
 * validator that checks the examples of the document itself
 * (`sicily-action.dolocal.web`, `src/developers/validate.js`).
 *
 * A keyword this validator does not understand is REPORTED, not assumed to be
 * satisfied: a validation that silently ignores a rule looks at less than it
 * claims. Responses are checked in lenient mode: a field the schema does not
 * declare is accepted (clients must ignore unknown fields).
 */
import { risolvi, documento } from './openapi.js'

const CAPITE = new Set([
  '$ref', 'allOf', 'anyOf', 'oneOf', 'nullable', 'type', 'enum', 'required', 'properties',
  'additionalProperties', 'items', 'minItems', 'maxItems', 'uniqueItems', 'minimum', 'maximum',
  'minLength', 'maxLength', 'pattern', 'format',
])
const DESCRITTIVE = new Set(['description', 'title', 'example', 'examples', 'default', 'deprecated', 'readOnly', 'writeOnly'])

export const tipoDi = (valore) =>
  valore === null ? 'null' : Array.isArray(valore) ? 'array' : Number.isInteger(valore) ? 'integer' : typeof valore

const combacia = (tipo, valore) => {
  const vero = tipoDi(valore)
  return tipo === 'number' ? vero === 'number' || vero === 'integer' : tipo === vero
}

const FORMATI = {
  'date-time': (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)),
  date: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v),
  uri: (v) => {
    try {
      return Boolean(new URL(v).protocol)
    } catch {
      return false
    }
  },
}

function dichiarate(schema, doc) {
  const nodo = risolvi(schema, doc)
  if (!nodo || typeof nodo !== 'object') return null
  let nomi = nodo.properties ? new Set(Object.keys(nodo.properties)) : null
  for (const parte of [...(nodo.allOf || []), ...(nodo.anyOf || []), ...(nodo.oneOf || [])]) {
    const altre = dichiarate(parte, doc)
    if (altre) nomi = new Set([...(nomi || []), ...altre])
  }
  return nomi
}

/** The errors of `valore` against `schema`: a list of sentences, empty when valid. */
export function convalida(valore, schema, doc = documento(), { rigoroso = false, dove = '$', ammesse = null } = {}) {
  const errori = []
  const nodo = risolvi(schema, doc)
  if (!nodo || typeof nodo !== 'object') return errori

  for (const parola of Object.keys(nodo)) {
    if (!CAPITE.has(parola) && !DESCRITTIVE.has(parola) && !parola.startsWith('x-')) {
      errori.push(`${dove}: the schema uses "${parola}", which this validator cannot read`)
    }
  }

  if (valore === null) {
    if (nodo.nullable === true) return errori
    if (nodo.type !== undefined) return [...errori, `${dove}: is null, and the schema does not allow it`]
  }

  const proprie = dichiarate(nodo, doc)
  const note = proprie || ammesse ? new Set([...(proprie || []), ...(ammesse || [])]) : null

  for (const parte of nodo.allOf || []) errori.push(...convalida(valore, parte, doc, { rigoroso, dove, ammesse: note }))
  if (nodo.anyOf && !nodo.anyOf.some((ramo) => convalida(valore, ramo, doc, { rigoroso: false, dove }).length === 0)) {
    errori.push(`${dove}: matches none of the anyOf alternatives`)
  }
  if (nodo.oneOf) {
    const buone = nodo.oneOf.filter((ramo) => convalida(valore, ramo, doc, { rigoroso: false, dove }).length === 0).length
    if (buone !== 1) errori.push(`${dove}: matches ${buone} oneOf alternatives, exactly one is required`)
  }

  if (nodo.type && !combacia(nodo.type, valore)) {
    return [...new Set([...errori, `${dove}: is ${tipoDi(valore)}, the schema wants ${nodo.type}`])]
  }
  if (nodo.enum && !nodo.enum.includes(valore)) errori.push(`${dove}: "${valore}" is not among the allowed values`)

  if (typeof valore === 'number') {
    if (nodo.minimum !== undefined && valore < nodo.minimum) errori.push(`${dove}: ${valore} is below the minimum ${nodo.minimum}`)
    if (nodo.maximum !== undefined && valore > nodo.maximum) errori.push(`${dove}: ${valore} is above the maximum ${nodo.maximum}`)
  }

  if (typeof valore === 'string') {
    if (nodo.minLength !== undefined && valore.length < nodo.minLength) errori.push(`${dove}: shorter than ${nodo.minLength}`)
    if (nodo.maxLength !== undefined && valore.length > nodo.maxLength) errori.push(`${dove}: longer than ${nodo.maxLength}`)
    if (nodo.pattern && !new RegExp(nodo.pattern).test(valore)) errori.push(`${dove}: "${valore.slice(0, 80)}" does not match ${nodo.pattern}`)
    if (nodo.format && FORMATI[nodo.format] && !FORMATI[nodo.format](valore)) errori.push(`${dove}: "${valore.slice(0, 80)}" is not a ${nodo.format}`)
  }

  if (Array.isArray(valore)) {
    if (nodo.minItems !== undefined && valore.length < nodo.minItems) errori.push(`${dove}: fewer than ${nodo.minItems} items`)
    if (nodo.maxItems !== undefined && valore.length > nodo.maxItems) errori.push(`${dove}: more than ${nodo.maxItems} items`)
    if (nodo.uniqueItems === true && new Set(valore.map((voce) => JSON.stringify(voce))).size !== valore.length) errori.push(`${dove}: has repeated items`)
    if (nodo.items) valore.forEach((voce, i) => errori.push(...convalida(voce, nodo.items, doc, { rigoroso, dove: `${dove}[${i}]` })))
  }

  if (tipoDi(valore) === 'object') {
    for (const nome of nodo.required || []) {
      if (!(nome in valore)) errori.push(`${dove}: "${nome}" is required and missing`)
    }
    for (const [nome, sotto] of Object.entries(nodo.properties || {})) {
      if (nome in valore) errori.push(...convalida(valore[nome], sotto, doc, { rigoroso, dove: `${dove}.${nome}` }))
    }
    const inPiu = note ? Object.keys(valore).filter((nome) => !note.has(nome)) : []
    if (nodo.additionalProperties && typeof nodo.additionalProperties === 'object') {
      for (const nome of inPiu) errori.push(...convalida(valore[nome], nodo.additionalProperties, doc, { rigoroso, dove: `${dove}.${nome}` }))
    } else if (nodo.additionalProperties === false || (rigoroso && nodo.additionalProperties !== true)) {
      for (const nome of inPiu) errori.push(`${dove}: "${nome}" is not declared by the schema`)
    }
  }

  return [...new Set(errori)]
}
