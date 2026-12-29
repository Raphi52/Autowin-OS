import { mkdtempSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { spawnSurvivable } from './survivable-spawn'

/**
 * LE POSTE GARDE TOUJOURS DES CŒURS LIBRES (29/12/2026). Deux agents ont lancé 8 puis 16 processus de
 * calcul sur 16 cœurs, le second par un script improvisé : le PC s'est figé jusqu'à l'appui sur le bouton
 * d'alimentation. Priorité basse et file des tests n'y pouvaient rien. Le plafond vaut pour la SOMME.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

const dossiers: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const d of dossiers.splice(0)) await supprimerArbreAsync(d, { tentatives: 50 })
})

const DUREE_MS = 6_000
const AGENTS = 2
const CALCULS = 2

/** Un agent lance ses calculs jusqu'à une heure commune, et rend le temps de processeur obtenu par chacun. */
const AGENT = `const { spawn } = require('node:child_process')
const calcul = 'const f=Date.now()+${DUREE_MS};while(Date.now()<f);const c=process.cpuUsage();process.stdout.write(String((c.user+c.system)/1000))'
Promise.all(Array.from({ length: ${CALCULS} }, () => new Promise((ok) => {
  const p = spawn(process.execPath, ['-e', calcul], { windowsHide: true })
  let s = ''
  p.stdout.on('data', (d) => (s += d))
  p.on('close', () => ok(Number(s)))
}))).then((t) => process.stdout.write(JSON.stringify({ ms: t.reduce((a, b) => a + b, 0) }) + '\\n'))`

/** Combien de cœurs les agents ont occupés, tous ensemble. */
async function coeursObtenus(pourcent: number): Promise<number> {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-plafond-'))
  dossiers.push(racine)
  const script = join(racine, 'agent.cjs')
  writeFileSync(script, AGENT)
  vi.stubEnv('AUTOWIN_PLAFOND_PROCESSEUR', `${pourcent}:test-${process.pid}-${pourcent}`)
  const mesures = await Promise.all(
    Array.from({ length: AGENTS }, async (_, n) => {
      const lignes: string[] = []
      const run = spawnSurvivable({
        bin: process.execPath,
        args: [script],
        journalRoot: racine,
        runId: `agent-${n}`
      })
      await run.tail((ligne) => lignes.push(ligne), {
        isComplete: () => run.child.exitCode !== null,
        pollMs: 50
      })
      run.release()
      await run.journalRange
      return (JSON.parse(lignes[0]) as { ms: number }).ms
    })
  )
  return mesures.reduce((somme, ms) => somme + ms, 0) / DUREE_MS
}

it.runIf(process.platform === 'win32')(
  'tous les agents ensemble restent sous le plafond, quoi qu’ils lancent',
  async () => {
    // Un seul cœur en tout pour quatre calculs : le test ne charge pas le poste qu'il protège.
    expect(await coeursObtenus(Math.floor(100 / availableParallelism()))).toBeLessThan(1.6)
  }
)
