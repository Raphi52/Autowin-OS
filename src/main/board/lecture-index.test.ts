import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { creerLectureSiChange, creerRelectureEspacee } from './lecture-index'

const A = { dossier: 'A', poste: 'moi' }
const B = { dossier: 'B', poste: 'moi' }

/** Un partage dont chaque passage attend qu'on le termine : l'ordre des réponses est choisi ici. */
function partageTenu(): {
  lire: ReturnType<typeof creerRelectureEspacee<string>>
  passages: { ou: string; finir: (lu: string) => void; echouer: (e: Error) => void }[]
  horloge: { t: number }
} {
  const horloge = { t: 0 }
  const passages: { ou: string; finir: (lu: string) => void; echouer: (e: Error) => void }[] = []
  const lire = creerRelectureEspacee<string>({
    relire: (dossier, poste) =>
      new Promise((finir, echouer) => passages.push({ ou: `${dossier}/${poste}`, finir, echouer })),
    maintenant: () => horloge.t,
    delaiMs: 1000
  })
  return { lire, passages, horloge }
}

describe('creerRelectureEspacee — un passage à la fois par dossier et par poste', () => {
  it('des demandes simultanées au même endroit partagent un seul passage', async () => {
    const { lire, passages } = partageTenu()
    const demandes = [lire(A), lire({ ...A }), lire(A)]
    expect(passages).toHaveLength(1)
    passages[0].finir('lu')
    expect(await Promise.all(demandes)).toEqual(['lu', 'lu', 'lu'])
  })

  it('deux dossiers et deux postes lus en même temps ne se mélangent pas, dans tout ordre de fin', async () => {
    const { lire, passages } = partageTenu()
    const demandes = [lire(A), lire(B), lire({ dossier: 'A', poste: 'toi' }), lire(A)]
    expect(passages.map((p) => p.ou)).toEqual(['A/moi', 'B/moi', 'A/toi'])
    for (const p of [...passages].reverse()) p.finir(p.ou)
    expect(await Promise.all(demandes)).toEqual(['A/moi', 'B/moi', 'A/toi', 'A/moi'])
    // Le plus lent, fini en dernier, n'a pas pris la place des autres.
    expect([await lire(B), await lire(A)]).toEqual(['B/moi', 'A/moi'])
    expect(passages).toHaveLength(3)
  })

  it('resservi pendant le délai, compté depuis la FIN du passage, puis relu', async () => {
    const { lire, passages, horloge } = partageTenu()
    const lente = lire(A)
    horloge.t = 5000
    passages[0].finir('un')
    expect(await lente).toBe('un')
    horloge.t = 5999
    expect(await lire(A)).toBe('un')
    expect(passages).toHaveLength(1)
    horloge.t = 6000
    const relue = lire(A)
    passages[1].finir('deux')
    expect(await relue).toBe('deux')
  })

  it('un passage en échec est dit à tous ceux qui l’attendent, puis repris sans délai', async () => {
    const { lire, passages } = partageTenu()
    const demandes = [lire(A), lire(A)]
    const autre = lire(B)
    passages[0].echouer(new Error('hors VPN'))
    passages[1].finir('B lu')
    for (const d of await Promise.allSettled(demandes))
      expect(d).toMatchObject({ status: 'rejected', reason: { message: 'hors VPN' } })
    expect(await autre).toBe('B lu')
    const reprise = lire(A)
    passages[2].finir('revenu')
    expect(await reprise).toBe('revenu')
  })
})

describe('creerLectureSiChange — un fichier inchangé n’est pas rouvert', () => {
  const dossiers: string[] = []
  afterEach(() => {
    for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const fichier = (contenu: string): string => {
    const d = mkdtempSync(join(tmpdir(), 'lecture-index-'))
    dossiers.push(d)
    writeFileSync(join(d, 'index.json'), contenu)
    return join(d, 'index.json')
  }

  it('resservi à date et taille égales, relu dès que l’une change, sans confondre deux fichiers', async () => {
    const analyses: string[] = []
    const lire = creerLectureSiChange<string>()
    const analyser = (contenu: string): string => {
      analyses.push(contenu)
      return contenu
    }
    const [un, deux] = [fichier('un'), fichier('deux')]
    expect(await lire(un, { mtimeMs: 1, size: 2 }, analyser)).toBe('un')
    expect(await lire(deux, { mtimeMs: 1, size: 2 }, analyser)).toBe('deux')
    writeFileSync(un, 'UN')
    expect(await lire(un, { mtimeMs: 1, size: 2 }, analyser)).toBe('un')
    expect(await lire(un, { mtimeMs: 2, size: 2 }, analyser)).toBe('UN')
    writeFileSync(un, 'trois')
    expect(await lire(un, { mtimeMs: 2, size: 5 }, analyser)).toBe('trois')
    expect(analyses).toEqual(['un', 'deux', 'UN', 'trois'])
  })

  it('un fichier illisible n’est pas retenu : il est rouvert au passage suivant', async () => {
    const lire = creerLectureSiChange<string>()
    const chemin = fichier('là')
    rmSync(chemin)
    const etat = { mtimeMs: 1, size: 3 }
    await expect(lire(chemin, etat, String)).rejects.toMatchObject({ code: 'ENOENT' })
    writeFileSync(chemin, 'là')
    expect(await lire(chemin, etat, String)).toBe('là')
  })
})
