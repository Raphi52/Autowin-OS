import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * LA LISTE DES SKILLS NE TIENT PAS LA FENÊTRE. Chaque message, chaque tour et chaque ouverture des
 * réglages relisait deux fois tous les SKILL.md en bloquant : 56 s de fenêtre figée d'un coup, disque
 * saturé (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

const dossiers: string[] = []
beforeEach(() => vi.resetModules())
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

function skill(racine: string, nom: string, description: string): void {
  mkdirSync(join(racine, nom), { recursive: true })
  writeFileSync(
    join(racine, nom, 'SKILL.md'),
    `---\nname: ${nom}\ndescription: ${description}\n---\n`
  )
}

function banc(): { racine: string; base: string } {
  const poste = mkdtempSync(join(tmpdir(), 'skills-sans-gel-'))
  dossiers.push(poste)
  const racine = join(poste, 'embarquees')
  skill(racine, 'build', 'répare')
  skill(racine, 'look', 'regarde')
  vi.stubEnv('AUTOWIN_SKILLS_ROOT', racine)
  vi.stubEnv('LOCALAPPDATA', poste)
  vi.stubEnv('APPDATA', poste)
  return { racine, base: join(poste, 'donnees') }
}
const lectures = (): string[] =>
  vi
    .mocked(fs.readFileSync)
    .mock.calls.map(([chemin]) => String(chemin))
    .filter((chemin) => chemin.endsWith('SKILL.md'))
const descriptions = (items: Array<{ id: string; description: string }>): Record<string, string> =>
  Object.fromEntries(items.map((s) => [s.id, s.description]))

describe('la liste des skills — sans gel', () => {
  it('la vue des capacités la lit sans bloquer, dès la première ouverture', async () => {
    banc()
    const { listCapabilities } = await import('../gardes/capability-controls')
    vi.mocked(fs.readFileSync).mockClear()
    expect(descriptions(await listCapabilities('skills'))).toMatchObject({
      build: 'répare',
      look: 'regarde'
    })
    expect(lectures()).toEqual([])
  })

  it('déjà lue, elle ne repasse plus par le disque en bloquant ; une description changée est vue', async () => {
    const { racine, base } = banc()
    const { nativeSkills } = await import('./native-registry')
    expect(descriptions(nativeSkills(base))).toMatchObject({ look: 'regarde' })
    vi.mocked(fs.readFileSync).mockClear()
    nativeSkills(base)
    skill(racine, 'look', 'lit l’écran')
    await attendreQue(() => descriptions(nativeSkills(base)).look === 'lit l’écran')
    expect(lectures()).toEqual([])
  })

  it('une skill ajoutée est vue tout de suite, une skill retirée disparaît tout de suite', async () => {
    const { racine, base } = banc()
    const { nativeSkills } = await import('./native-registry')
    nativeSkills(base)
    await new Promise((r) => setTimeout(r, 30))
    skill(racine, 'neuve', 'vient d’arriver')
    expect(descriptions(nativeSkills(base))).toMatchObject({ neuve: 'vient d’arriver' })
    await new Promise((r) => setTimeout(r, 30))
    supprimerArbre(join(racine, 'neuve'))
    expect(Object.keys(descriptions(nativeSkills(base)))).toEqual(['build', 'look'])
  })
})
