import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { reglagesCliAutowin } from './claude'
import { jouerLeVraiCli, VERSION } from './vrai-cli.harness'

/** Ce que l'agent reçoit d'une commande qui écrit 42 Ko, sur le VRAI CLI et un faux modèle local. */
async function resultatDe42Ko(change: (r: Record<string, unknown>) => void): Promise<string> {
  // Préfixe d'un dossier de réglages vivant : le nettoyeur de fin de suite l'épargne.
  const dir = mkdtempSync(join(tmpdir(), 'autowin-os-settings-'))
  try {
    const garde = join(dir, 'garde.mjs')
    writeFileSync(garde, '', 'utf8')
    writeFileSync(
      join(dir, 'long.mjs'),
      "console.log(('x'.repeat(99) + '\\n').repeat(420) + 'FIN')"
    )
    const reglages = reglagesCliAutowin(garde)
    change(reglages)
    const settings = join(dir, 'settings.json')
    writeFileSync(settings, JSON.stringify(reglages), 'utf8')
    const { resultats } = await jouerLeVraiCli({
      dir,
      settings,
      cwd: dir,
      outils: 'Bash',
      gitBash: true,
      appels: () => [
        { name: 'Bash', input: { command: 'node long.mjs', description: 'sortie longue' } }
      ]
    })
    return JSON.stringify(resultats[0])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

it.skipIf(!VERSION)(
  'un résultat de 42 Ko arrive en entier à l’agent, et seulement grâce à notre réglage',
  async () => {
    const avec = await resultatDe42Ko(() => undefined)
    expect(avec).not.toContain('Output too large')
    expect(avec.length).toBeGreaterThan(42_000)

    const sans = await resultatDe42Ko((r) => delete r.bashOutputMaxChars)
    expect(sans).toContain('Output too large')
    expect(sans.length).toBeLessThan(10_000)
  },
  120_000
)
