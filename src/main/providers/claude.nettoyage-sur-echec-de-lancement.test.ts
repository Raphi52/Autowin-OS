import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isolerTemp, PREFIXES_APPEL, type TempIsole } from '../fichiers/temp-isole.test-helpers'
import { ClaudeCliAdapter } from './claude'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, rm: vi.fn(fs.rm) }
})

// Sur Windows, le processus introuvable produit error puis close. Une garde textuelle
// sur le seul gestionnaire error ne voit ni la double suppression ni le retour prématuré.
describe('claude — un lancement raté ne laisse pas de temporaires derrière lui', () => {
  const prefixes = [...PREFIXES_APPEL, 'autowin-os-mcp-', 'autowin-os-attachments-']
  let temp: TempIsole
  let dossiers: string[]

  beforeEach(async () => {
    temp = isolerTemp(prefixes)
    vi.stubEnv('AUTOWIN_DETACHED_RUNS', '0')
    vi.mocked(rm).mockClear()
    dossiers = []
    // Le chemin absolu dans le dossier vide exclut toute résolution vers un CLI installé.
    const appel = new ClaudeCliAdapter({ bin: join(temp.racine, 'absent.exe') }).send(
      [
        {
          role: 'user',
          content: 'essai local',
          attachments: [
            { name: 'note.txt', mimeType: 'text/plain', kind: 'text', size: 3, content: 'abc' }
          ]
        }
      ],
      {
        system: 'S'.repeat(5_000),
        skillNodeTools: { mcpConfig: '{}', allowedTools: [], sansServeursUtilisateur: true },
        observePrompt: () => {
          dossiers = temp.lister()
        }
      }
    )
    await expect(appel.next()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  afterEach(async () => {
    await Promise.allSettled(vi.mocked(rm).mock.results.map((r) => r.value))
    vi.unstubAllEnvs()
    temp.demonter()
  })

  it.each(prefixes)('retire %s avant de rendre l’erreur', (prefixe) => {
    expect(dossiers.some((nom) => nom.startsWith(prefixe))).toBe(true)
    expect(temp.lister().some((nom) => nom.startsWith(prefixe))).toBe(false)
  })

  it('termine exactement une suppression asynchrone par dossier', () => {
    expect(dossiers).toHaveLength(prefixes.length)
    const suppressions = vi.mocked(rm).mock
    for (const nom of dossiers) {
      const chemin = join(temp.racine, nom)
      expect(suppressions.calls.filter(([cible]) => cible === chemin)).toHaveLength(1)
      const index = suppressions.calls.findIndex(([cible]) => cible === chemin)
      expect(suppressions.settledResults[index]).toMatchObject({ type: 'fulfilled' })
    }
  })
})
