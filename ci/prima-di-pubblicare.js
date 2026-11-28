// Guard against an accidental publish: the package is "private" until Dolocal decides to
// publish it, and even then only from a clean tree with the tests green.
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
if (pkg.private) throw new Error('package.json says "private": publishing is a decision of Dolocal, not of a script')
if (execSync('git status --porcelain').toString().trim()) throw new Error('the working tree is not clean')
execSync('npm test', { stdio: 'inherit' })
