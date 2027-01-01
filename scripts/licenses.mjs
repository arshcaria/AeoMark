// Collects the licenses of everything that ends up in the installer.
//   node scripts/licenses.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = 'x86_64-pc-windows-msvc'
const manifest = ['--locked', '--manifest-path', join(root, 'src-tauri/Cargo.toml')]
const cargo = (...args) => execFileSync('cargo', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] })
const isLicense = (name) => /^(licen[sc]e|copying|notice|unlicense|copyright)/i.test(name)

function texts(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && isLicense(f.name))
    .map((f) => readFileSync(join(dir, f.name), 'utf8').replace(/\r\n/g, '\n').trim())
    .filter(Boolean)
}

const packages = []

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages
for (const [path, info] of Object.entries(lock)) {
  const dir = join(root, path)
  if (!path || info.dev || (info.optional && !existsSync(dir))) continue
  const name = path.replace(/^.*node_modules\//, '')
  packages.push({ name, version: info.version, license: info.license, url: `https://www.npmjs.com/package/${name}/v/${info.version}`, texts: texts(dir) })
}

const metadata = JSON.parse(cargo('metadata', '--format-version', '1', '--filter-platform', target, ...manifest))
const used = new Set(
  cargo('tree', '--target', target, '-e', 'normal', '--prefix', 'none', '-f', '{p}', ...manifest)
    .split('\n').filter(Boolean).map((line) => line.split(' ').slice(0, 2).join(' ')),
)
const crates = metadata.packages.filter((p) => p.source && used.has(`${p.name} v${p.version}`))
const byName = (name) => texts(dirname(crates.find((p) => p.name === name).manifest_path))
for (const p of crates) {
  let found = texts(dirname(p.manifest_path))
  // These crates are published without their license text.
  if (!found.length && p.name === 'alloc-stdlib') found = byName('alloc-no-stdlib')
  if (!found.length && p.license === 'MPL-2.0') found = byName('cssparser')
  if (!found.length && p.license === 'MIT') {
    const mit = readFileSync(join(root, 'node_modules/temml/LICENSE'), 'utf8').replace(/\r\n/g, '\n').trim()
    found = [mit.replace(/^Copyright.*$/m, `Copyright (c) ${p.authors.join(', ') || `the ${p.name} authors`}`)]
  }
  packages.push({ name: p.name, version: p.version, license: p.license, url: `https://crates.io/crates/${p.name}/${p.version}`, texts: found })
}

const missing = packages.filter((p) => !p.license || !p.texts.length)
if (missing.length) throw new Error(`No license found for: ${missing.map((p) => p.name).join(', ')}`)

// Packages that share a text are listed above one copy of it.
const groups = new Map()
for (const p of packages) for (const text of p.texts) {
  if (!groups.has(text)) groups.set(text, new Set())
  groups.get(text).add(`${p.name} ${p.version}`)
}
const line = '='.repeat(78)
const out = [
  'AeoMark contains the third-party packages below. Their source code is available',
  'at the addresses listed. The license texts follow the list.',
  '',
  ...packages.map((p) => `${p.name} ${p.version} (${p.license})\n  ${p.url}`),
  ...[...groups].map(([text, names]) => `\n${line}\n${[...names].join(', ')}\n${line}\n\n${text}`),
  '',
].join('\n')
writeFileSync(join(root, 'src-tauri/THIRD_PARTY_LICENSES.txt'), out)
console.log(`${packages.length} packages, ${groups.size} license texts`)
