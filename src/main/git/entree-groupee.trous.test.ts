import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { controlerUnGroupeCoupe, lireLesGroupesNotes } from './entree-groupee'

/**
 * Les notes laissées par un groupe que la fermeture de l'app a coupé. Une note illisible n'est pas une note
 * absente : l'effacer ferait oublier un contrôle dû. Les vrais dépôts sont dans `entree-groupee.test.ts`.
 */
const NOTE = JSON.stringify({ repo: 'depot', base: 'base', membres: [] })
let journal: string
beforeEach(() => {
  journal = mkdtempSync(join(tmpdir(), 'autowin-notes-'))
})

describe('les notes des groupes coupés', () => {
  it('chaque note rend son dépôt ; écrite à moitié, elle s’efface ; sans journal, rien', async () => {
    writeFileSync(join(journal, 'a.json'), NOTE)
    writeFileSync(join(journal, 'b.json'), '{"repo":')
    expect(await lireLesGroupesNotes(journal)).toEqual([
      { fichier: join(journal, 'a.json'), repo: 'depot' }
    ])
    expect(readdirSync(journal)).toEqual(['a.json'])
    expect(await lireLesGroupesNotes(join(journal, 'absent'))).toEqual([])
  })

  it('illisible pour une autre raison : l’erreur remonte, et la note reste', async () => {
    mkdirSync(join(journal, 'tenue.json'))
    await expect(lireLesGroupesNotes(journal)).rejects.toThrow()
    expect(existsSync(join(journal, 'tenue.json'))).toBe(true)
    const controler = vi.fn()
    await expect(
      controlerUnGroupeCoupe(join(journal, 'tenue.json'), controler, vi.fn())
    ).rejects.toThrow()
    writeFileSync(join(journal, 'fichier'), '')
    await expect(lireLesGroupesNotes(join(journal, 'fichier'))).rejects.toThrow()
  })

  it('effacée depuis : rien à contrôler, rien à dire', async () => {
    const [controler, annoncer] = [vi.fn(), vi.fn()]
    await controlerUnGroupeCoupe(join(journal, 'partie.json'), controler, annoncer)
    expect(controler).not.toHaveBeenCalled()
    expect(annoncer).not.toHaveBeenCalled()
  })
})
