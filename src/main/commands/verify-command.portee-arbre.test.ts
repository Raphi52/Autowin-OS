import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { porteeDuVert } from './verify-command'
import { AppCommandBus } from './commands'
import { readGitState } from '../git/git-read-main'
import { supprimerArbre } from '../fichiers/fs-supprimer'

vi.mock('../git/git-read-main', async (importer) => ({
  ...(await importer<typeof import('../git/git-read-main')>()),
  readGitState: vi.fn()
}))

/**
 * UN VERT D'ARBRE SALE N'ATTESTE PAS L'ETAT COMMITE.
 *
 * Defaut mesure le 2026-08-22. Un agent a lance la suite via `verify`, obtenu
 * « exit 0, 713 fichiers / 7754 tests », et conclu « Base unitaire prouvee verte, PRETE POUR LA
 * FUSION » — puis recommande la fusion. Or la suite avait tourne dans l'arbre de travail PARTAGE,
 * qui portait alors 14 fichiers non commites d'autres sessions. Mesure independante le meme jour :
 * `origin/main` avait 3 tests ROUGES pendant que le meme arbre rendait vert, dont un rendu vert par
 * une SUPPRESSION non commitee — un test supprime ne passe pas, il se tait.
 *
 * `verify` ne peut pas empecher l'agent de conclure ; il peut refuser de lui laisser croire que sa
 * portee est plus large qu'elle ne l'est. Meme regle que `edit_file`, qui NOMME deja sa portee
 * (« un vert dont on ignore l'etendue se lit plus large qu'il n'est ») — on la reprend, on n'en
 * invente pas une deuxieme.
 */
describe('verify — le vert nomme sa portée', () => {
  it('arbre propre : rien à dire, le vert porte sur l’état commité', () => {
    expect(porteeDuVert([])).toBeUndefined()
  })

  it('arbre sale : dit que le vert n’atteste PAS l’état commité', () => {
    const note = porteeDuVert(['src/a.ts', 'src/b.ts'])
    expect(note).toBeDefined()
    expect(note).toMatch(/n['’]atteste pas/i)
    expect(note).toMatch(/commit/i)
  })

  it('NOMME les fichiers au lieu de les compter', () => {
    // Même règle que le gate : « 2 fichiers » n'est pas actionnable, il faut savoir lesquels.
    const note = porteeDuVert(['src/a.ts', 'src/b.ts']) ?? ''
    expect(note).toContain('src/a.ts')
    expect(note).toContain('src/b.ts')
  })

  it('au-delà de cinq fichiers, nomme les cinq premiers et compte le reste', () => {
    // Ne pas inonder le contexte du tour : la note doit rester lisible.
    const note = porteeDuVert(['a', 'b', 'c', 'd', 'e', 'f', 'g']) ?? ''
    expect(note).toContain('a')
    expect(note).toContain('e')
    expect(note).not.toContain('"f"')
    expect(note).toMatch(/2 autre/)
  })

  it('avertit qu’une SUPPRESSION non commitée fait taire un test', () => {
    // C'est le piege exact qui a masque un rouge : sans cette phrase, la note serait incomplete.
    expect(porteeDuVert(['src/x.test.ts'])).toMatch(/supprim/i)
  })
})

/** Une note que personne n'ajoute au verdict serait du théâtre : le vrai `verify` est joué. */
describe('la note de portée est réellement branchée sur `verify`', () => {
  async function verifier(modifies: string[]): Promise<string> {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-portee-'))
    onTestFinished(() => supprimerArbre(dossier))
    writeFileSync(join(dossier, 'package.json'), '{"scripts":{"test":"vitest run"}}')
    writeFileSync(join(dossier, 'a.test.ts'), '')
    const changes = modifies.map((path) => ({ path }))
    vi.mocked(readGitState).mockResolvedValue({ state: { changes } } as never)
    const bus = new AppCommandBus({ executionWorkspace: dossier } as never, () => {})
    const vert = { allowed: true, ok: true, exitCode: 0, command: 'npm test', output: '1 passed' }
    vi.spyOn(bus, 'spawnVerify').mockResolvedValue(vert)
    return (await bus.runVerifyAt(dossier, undefined, 'a.test.ts')).output
  }

  it('arbre sale : la note du lecteur git précède la sortie, qui reste entière', async () => {
    const note = porteeDuVert(['src/z.ts'])!
    const sortie = await verifier(['src/z.ts'])
    expect(sortie.startsWith(note)).toBe(true)
    expect(sortie.endsWith('1 passed')).toBe(true)
  })

  it('arbre propre : la sortie part seule', async () => {
    expect(await verifier([])).toBe('1 passed')
  })
})
