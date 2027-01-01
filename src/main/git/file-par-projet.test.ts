import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { cleDuProjet, EntreesDuProjet, FileParCle } from './file-par-projet'

const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})

/** Un geste que le test termine lui-même. */
function tenu(): { geste: () => Promise<void>; finir: () => void; commence: () => boolean } {
  let finir!: () => void
  let commence = false
  const attente = new Promise<void>((suite) => (finir = suite))
  return {
    geste: () => {
      commence = true
      return attente
    },
    finir,
    commence: () => commence
  }
}
const unTour = (): Promise<void> => new Promise((suite) => setTimeout(suite))

describe('FileParCle', () => {
  it('même clé : un à la fois, dans l’ordre ; autre clé : sans attendre', async () => {
    const file = new FileParCle()
    const [a1, a2, b] = [tenu(), tenu(), tenu()]
    void file.passer(['a'], a1.geste)
    const second = file.passer(['a'], a2.geste)
    void file.passer(['b'], b.geste)
    await unTour()
    expect([a1.commence(), a2.commence(), b.commence()]).toEqual([true, false, true])
    a1.finir()
    await unTour()
    expect(a2.commence()).toBe(true)
    a2.finir()
    await second
  })

  it('un geste à deux clés attend les deux, et retient les deux', async () => {
    const file = new FileParCle()
    const [a, b, ab, apres] = [tenu(), tenu(), tenu(), tenu()]
    void file.passer(['a'], a.geste)
    void file.passer(['b'], b.geste)
    void file.passer(['a', 'b'], ab.geste)
    void file.passer(['b'], apres.geste)
    a.finir()
    await unTour()
    expect(ab.commence()).toBe(false)
    b.finir()
    await unTour()
    expect([ab.commence(), apres.commence()]).toEqual([true, false])
    ab.finir()
    await unTour()
    expect(apres.commence()).toBe(true)
  })

  it('un geste qui échoue rend son erreur et laisse passer le suivant', async () => {
    const file = new FileParCle()
    const rate = file.passer(['a'], async () => {
      throw new Error('raté')
    })
    const suivant = file.passer(['a'], async () => 'passé')
    await expect(rate).rejects.toThrow('raté')
    await expect(suivant).resolves.toBe('passé')
  })
})

describe('EntreesDuProjet : les fils dont un travail attend son entrée', () => {
  const travail = (fil: string, entrerSeul: () => Promise<void>) => ({
    entrerSeul,
    groupe: {
      repo: 'depot',
      fil,
      poser: async () => undefined,
      entrer: async () => undefined,
      avertir: (resultat: void) => resultat
    }
  })

  it('un fil y est de son arrivée à sa dernière issue, contrôle et échec compris', async () => {
    const file = new EntreesDuProjet()
    const [a, b, b2] = [tenu(), tenu(), tenu()]
    const premier = file.entrer('p', travail('conv-1', a.geste))
    const second = file.entrer(
      'p',
      travail('conv-2', () => b.geste().then(() => Promise.reject(new Error('rouge'))))
    )
    const troisieme = file.entrer('p', travail('conv-2', b2.geste))
    await unTour()
    expect(a.commence()).toBe(true)
    expect([...file.filsEnEntree()]).toEqual(['conv-1', 'conv-2'])
    a.finir()
    await premier
    expect([...file.filsEnEntree()]).toEqual(['conv-2'])
    b.finir()
    await expect(second).rejects.toThrow('rouge')
    expect([...file.filsEnEntree()]).toEqual(['conv-2'])
    b2.finir()
    await troisieme
    expect([...file.filsEnEntree()]).toEqual([])
  })
})

describe('cleDuProjet', () => {
  it('une copie de travail rangée hors du dépôt a la clé de son dépôt ; un autre dépôt, la sienne', () => {
    const racine = mkdtempSync(join(tmpdir(), 'cle-du-projet-'))
    dossiers.push(racine)
    const [depot, copie, autre] = ['depot', 'copie', 'autre'].map((nom) => join(racine, nom))
    const enregistrement = join(depot, '.git', 'worktrees', 'conv-1')
    mkdirSync(enregistrement, { recursive: true })
    writeFileSync(join(enregistrement, 'commondir'), '../..\n')
    mkdirSync(copie)
    writeFileSync(join(copie, '.git'), `gitdir: ${enregistrement}\n`)
    mkdirSync(join(autre, '.git'), { recursive: true })
    expect(cleDuProjet(copie)).toBe(cleDuProjet(depot))
    expect(cleDuProjet(autre)).not.toBe(cleDuProjet(depot))
    expect(cleDuProjet(join(racine, 'absent'))).not.toBe('')
  })
})
