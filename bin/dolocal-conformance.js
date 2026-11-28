#!/usr/bin/env node
import { principale } from '../src/cli.js'

principale().then((codice) => {
  process.exitCode = codice
})
