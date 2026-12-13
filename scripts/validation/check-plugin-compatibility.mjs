/** Replicate DSH's plugin compatibility verdict for every supported runtime version.
 *
 * The verdict comes from the installed `@deepseek-ai/dsh-app-boot`'s own
 * `evaluatePluginCompatibility`, so `engines.dsh` decides alone when present
 * (DSH 0.2.1-alpha.3 and later) and the DSH peer ranges decide otherwise.
 *
 * Also pins the declared-range policy with hypothetical runtimes: later 0.3.x
 * releases must be accepted (a routine DSH upgrade inside the declared bound
 * must not read as "incompatible"), while releases before the validated
 * baseline and the next minor line must stay rejected. If the bound is ever
 * moved on purpose, update these lists together with `engines.dsh` and the
 * peer ranges.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { supportedVersions } from './compatibility-versions.mjs'

const require = createRequire(import.meta.url)
const { evaluatePluginCompatibility } = await import(require.resolve('@deepseek-ai/dsh-app-boot'))
// Resolve semver through DSH itself, so the peer check below reuses the exact judge DSH applies.
const semver = createRequire(require.resolve('@deepseek-ai/dsh-app-boot'))('semver')

const manifests = ['package.json', 'packages/jev/package.json'].map((file) => ({ file, manifest: JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')) }))

const hypotheticalInside = ['0.3.0-rc.2', '0.3.0', '0.3.1-alpha.1', '0.3.9']
const hypotheticalOutside = ['0.1.7-rc.2', '0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-alpha.1', '0.4.0-alpha.1', '0.4.0']

let failures = 0
const check = (version, expected) => {
  for (const { file, manifest } of manifests) {
    const issue = evaluatePluginCompatibility(manifest, {}, version)
    // Peers are ignored by DSH while engines.dsh exists; keep them truthful for tools that still read them.
    const stalePeers = Object.entries(manifest.peerDependencies ?? {})
      .filter(([name, range]) => (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
        && semver.satisfies(version, range, { includePrerelease: true }) !== expected)
      .map(([name]) => name)
    const accepted = issue === undefined
    if (accepted === expected && stalePeers.length === 0) { console.log(`ok   ${version.padEnd(16)} ${file}`); continue }
    failures += 1
    console.log(`FAIL ${version.padEnd(16)} ${file} expected ${expected ? 'accepted' : 'rejected'} -> ${JSON.stringify(issue?.requirements ?? {})}${stalePeers.length ? ` peers disagree: ${stalePeers.join(', ')}` : ''}`)
  }
}
for (const version of supportedVersions) check(version, true)
for (const version of hypotheticalInside) check(version, true)
for (const version of hypotheticalOutside) check(version, false)
console.log(failures === 0 ? '\nall manifests accepted by every supported runtime' : `\n${failures} incompatible manifest/runtime pairs`)
process.exit(failures === 0 ? 0 : 1)
