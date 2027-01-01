import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { lancerClaude } from './claude-lance.test-helpers'

vi.mock('node:child_process', async (original) =>
  (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
)

/** Chaque appel synchrone du code de production au disque : son nom et le chemin visé. */
const synchrones = vi.hoisted(() => [] as { nom: string; chemin: string }[])
vi.mock('node:fs', async (original) => {
  const reel = await original<typeof import('node:fs')>()
  const espionnes = Object.fromEntries(
    Object.entries(reel)
      .filter(([nom, valeur]) => nom.endsWith('Sync') && typeof valeur === 'function')
      .map(([nom, valeur]) => [
        nom,
        (...args: unknown[]) => {
          synchrones.push({ nom, chemin: String(args[0]) })
          return (valeur as (...a: unknown[]) => unknown)(...args)
        }
      ])
  )
  return { ...reel, ...espionnes }
})

/*
 * LES REGLAGES ET LE JOURNAL D'UN APPEL CLAUDE S'ECRIVENT SANS FIGER LA FENETRE.
 *
 * A chaque appel, `send` cree un dossier temporaire `autowin-os-settings-*`, y ecrit le script de
 * garde puis `settings.json`, ouvre le journal qui survit a l'app et ecrit le message du relais. En
 * synchrone, la boucle du processus principal attendait le disque :
 *  - `gels.jsonl` 2026-10-11 14:12 : 99 121 ms en `writeFileSync …/garde-git-destructeur.mjs`,
 *    pendant qu'un `pip install torch` saturait les disques ;
 *  - 14:15 : 9 930 ms sur UN `openSync …stdout.jsonl` ; 14:13 : 1 726 ms sur UN `writeFileSync …stdin`.
 */
let journaux = ''
beforeEach(() => {
  journaux = mkdtempSync(join(tmpdir(), 'autowin-journaux-'))
  synchrones.length = 0
})
afterEach(() => supprimerArbre(journaux))

/** Jusqu'au lancement seulement : c'est la preparation qui figeait. */
async function appelsJusquAuLancement(): Promise<{ nom: string; chemin: string }[]> {
  let vus: { nom: string; chemin: string }[] = []
  await lancerClaude(
    { conversationId: 'conv-7', workspaceCwd: __dirname, system: 'x'.repeat(4_001) },
    { journaux, auLancement: () => (vus = [...synchrones]) }
  )
  return vus
}

describe('claude — la preparation de l’appel ne fige pas la boucle', () => {
  it('l’espion voit bien le code de production', async () => {
    // Sans cette verification, un double inoperant rendrait les deux cas suivants toujours verts.
    expect(await appelsJusquAuLancement()).not.toEqual([])
  })

  it('aucune E/S synchrone sur le dossier des reglages ni celui du prompt systeme', async () => {
    const vus = await appelsJusquAuLancement()
    expect(vus.filter(({ chemin }) => /autowin-os-(settings|system)-/.test(chemin))).toEqual([])
  })

  it('aucune ouverture ni ecriture synchrone du journal et du message de l’appel', async () => {
    const vus = await appelsJusquAuLancement()
    expect(vus.filter(({ chemin }) => /\.stdout\.jsonl|\.stdin$/.test(chemin))).toEqual([])
  })
})
