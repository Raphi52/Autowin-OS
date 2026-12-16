import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { boardDuCollegue, creerLecteurDesCollegues, nomDuCollegue } from './board-collegues'

const dossiers: string[] = []
afterEach(() => {
  for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
})

function dossierDuBoard(): string {
  const d = mkdtempSync(join(tmpdir(), 'board-collegues-'))
  dossiers.push(d)
  return d
}

function postIt(conversationId: string, nom?: string): Record<string, unknown> {
  return {
    conversationId,
    titre: `Fil ${conversationId}`,
    projet: { cle: 'D:\\AutoWinOS', libelle: 'AutoWinOS' },
    etage: 'en-cours',
    etatPreuve: 'en-cours',
    derniereDemande: '2026-10-28T09:00:00.000Z',
    ...(nom ? { demandeur: { nom, email: `${nom}@ex.fr` } } : {}),
    demandes: [
      {
        rang: 0,
        titre: 'corrige le bouton',
        statut: 'en-cours',
        constat: 'tour en cours',
        date: '2026-10-28T09:00:00.000Z'
      }
    ]
  }
}

function ecrireBoard(dossier: string, poste: string, postIts: unknown[]): string {
  mkdirSync(join(dossier, poste), { recursive: true })
  const fichier = join(dossier, poste, 'board.json')
  writeFileSync(
    fichier,
    JSON.stringify({
      format: 'autowin-board/1',
      poste,
      enregistreA: '2026-10-28T10:00:00Z',
      postIts
    })
  )
  return fichier
}

describe('boardDuCollegue — le fichier d’un autre poste est une donnée, contrôlée champ par champ', () => {
  it('garde les post-it bien formés et écarte les autres un à un', () => {
    const lu = boardDuCollegue(
      'jdupont',
      JSON.stringify({
        format: 'autowin-board/1',
        postIts: [
          postIt('conv-1', 'Jean Dupont'),
          { ...postIt('conv-2'), etage: 'n-importe-quoi' },
          { ...postIt('conv-3'), demandes: [] },
          'pas un post-it'
        ]
      })
    )
    expect(lu?.postIts.map((p) => p.conversationId)).toEqual(['conv-1'])
    // Sans `nom` écrit par son poste : son compte, pas le demandeur git.
    expect(lu?.nom).toBe('jdupont')
  })

  it('refuse un JSON cassé ou un autre format', () => {
    expect(boardDuCollegue('x', '{pas du json')).toBeNull()
    expect(boardDuCollegue('x', JSON.stringify({ format: 'autre/1', postIts: [] }))).toBeNull()
  })

  it('retire les caractères de contrôle et borne les textes', () => {
    const lu = boardDuCollegue(
      'x',
      JSON.stringify({
        format: 'autowin-board/1',
        postIts: [{ ...postIt('conv-1'), titre: `a\u0007b${'z'.repeat(5000)}` }]
      })
    )
    const titre = lu?.postIts[0].titre ?? ''
    expect(titre.startsWith('abz')).toBe(true)
    expect(titre.length).toBeLessThanOrEqual(4000)
  })

  // La fiche montre le message ENTIER du collègue, ses retours à la ligne compris.
  it('relit le message entier d’une demande, sauts de ligne gardés, et s’en passe s’il manque', () => {
    const base = postIt('conv-1')
    const demande = (base.demandes as Record<string, unknown>[])[0]
    const lu = boardDuCollegue(
      'x',
      JSON.stringify({
        format: 'autowin-board/1',
        postIts: [
          { ...base, demandes: [{ ...demande, texte: 'ligne une\nligne\u0007 deux' }] },
          postIt('conv-2')
        ]
      })
    )
    expect(lu?.postIts[0].demandes[0].texte).toBe('ligne une\nligne deux')
    expect(lu?.postIts[1].demandes[0]).not.toHaveProperty('texte')
  })

  // Un poste avec identité git affichait un surnom git, un poste sans son compte.
  it('nomme le collègue par le nom que son poste écrit, sinon par son compte — jamais par git', () => {
    const avecNom = boardDuCollegue(
      'jdupont',
      JSON.stringify({
        format: 'autowin-board/1',
        nom: 'Jean Dupont',
        postIts: [postIt('conv-1', 'Surnom'), postIt('conv-2', 'Surnom')]
      })
    )
    expect(avecNom?.nom).toBe('Jean Dupont')
    // Fichier d'avant le réglage (sans `nom`) : le compte Windows, pas le demandeur git majoritaire.
    const sansNom = boardDuCollegue(
      'jdupont',
      JSON.stringify({
        format: 'autowin-board/1',
        postIts: [postIt('conv-1', 'Jean'), postIt('conv-3', 'Jean')]
      })
    )
    expect(sansNom?.nom).toBe('jdupont')
    // Un nom illisible ou trop long venu du partage ne passe pas.
    expect(nomDuCollegue('jdupont', 42)).toBe('jdupont')
    expect(nomDuCollegue('jdupont', 'x'.repeat(500))).toBe('jdupont')
    expect(nomDuCollegue('jdupont', '  Jean\u0007  D. ')).toBe('Jean D.')
  })
})

describe('creerLecteurDesCollegues — relit les AUTRES sous-dossiers du dossier du Board', () => {
  it('lit les collègues et jamais le sous-dossier de ce poste', async () => {
    const dossier = dossierDuBoard()
    ecrireBoard(dossier, 'prenom.nom', [postIt('conv-9', 'Moi')])
    ecrireBoard(dossier, 'jdupont', [postIt('conv-1', 'Jean Dupont')])
    mkdirSync(join(dossier, 'vide'))
    const lecteur = creerLecteurDesCollegues({
      ou: () => ({ dossier, poste: 'Prenom.Nom' })
    })
    const lu = await lecteur.lire()
    expect(lu.collegues.map((c) => c.poste)).toEqual(['jdupont'])
    // Son fichier n'écrit pas de `nom` : son compte Windows.
    expect(lu.collegues[0].nom).toBe('jdupont')
    expect(lu.erreur).toBeUndefined()
  })

  it('sans dossier choisi, aucun collègue et aucune lecture', async () => {
    const lecteur = creerLecteurDesCollegues({ ou: () => null })
    expect(await lecteur.lire()).toEqual({ collegues: [] })
  })

  it('dit en clair un dossier injoignable, sans lever', async () => {
    const absent = join(dossierDuBoard(), 'absent')
    const lecteur = creerLecteurDesCollegues({ ou: () => ({ dossier: absent, poste: 'moi' }) })
    const lu = await lecteur.lire()
    expect(lu.collegues).toEqual([])
    expect(lu.erreur).toMatch(/injoignable/)
  })

  it('nomme un Board illisible sans priver les autres', async () => {
    const dossier = dossierDuBoard()
    ecrireBoard(dossier, 'jdupont', [postIt('conv-1', 'Jean')])
    mkdirSync(join(dossier, 'casse'))
    writeFileSync(join(dossier, 'casse', 'board.json'), '{oups')
    const lu = await creerLecteurDesCollegues({ ou: () => ({ dossier, poste: 'moi' }) }).lire()
    expect(lu.collegues.map((c) => c.poste)).toEqual(['jdupont'])
    expect(lu.erreur).toContain('casse')
  })

  it('espace deux relectures, puis relit un fichier qui a changé', async () => {
    const dossier = dossierDuBoard()
    const fichier = ecrireBoard(dossier, 'jdupont', [postIt('conv-1', 'Jean')])
    let t = 0
    const lecteur = creerLecteurDesCollegues({
      ou: () => ({ dossier, poste: 'moi' }),
      maintenant: () => t,
      delaiMs: 1000
    })
    expect((await lecteur.lire()).collegues[0].postIts).toHaveLength(1)
    ecrireBoard(dossier, 'jdupont', [postIt('conv-1', 'Jean'), postIt('conv-2', 'Jean')])
    // Date de modification forcée : deux écritures dans la même milliseconde garderaient la même.
    utimesSync(fichier, new Date(), new Date(Date.now() + 5000))
    t = 500
    expect((await lecteur.lire()).collegues[0].postIts).toHaveLength(1)
    t = 2000
    expect((await lecteur.lire()).collegues[0].postIts).toHaveLength(2)
  })

  it('le dossier du Board change pendant une lecture : chacun reçoit les collègues du sien', async () => {
    const [ancien, nouveau] = [dossierDuBoard(), dossierDuBoard()]
    ecrireBoard(ancien, 'jdupont', [postIt('conv-1')])
    ecrireBoard(nouveau, 'mmartin', [postIt('conv-2')])
    let dossier = ancien
    const lecteur = creerLecteurDesCollegues({
      ou: () => ({ dossier, poste: 'moi' }),
      maintenant: () => 0
    })
    const postes = async (lu: ReturnType<typeof lecteur.lire>): Promise<string[]> =>
      (await lu).collegues.map((c) => c.poste)
    const avant = lecteur.lire()
    dossier = nouveau
    const apres = lecteur.lire()
    expect(await postes(apres)).toEqual(['mmartin'])
    expect(await postes(avant)).toEqual(['jdupont'])
    // La lecture de l'ancien dossier, finie entre-temps, ne tient pas lieu de celle du nouveau.
    expect(await postes(lecteur.lire())).toEqual(['mmartin'])
  })

  it('le sous-dossier de ce poste change : la liste gardée pour l’autre n’est pas servie', async () => {
    const dossier = dossierDuBoard()
    ecrireBoard(dossier, 'ancien-nom', [postIt('conv-1')])
    ecrireBoard(dossier, 'jdupont', [postIt('conv-2')])
    let poste = 'ancien-nom'
    const lecteur = creerLecteurDesCollegues({
      ou: () => ({ dossier, poste }),
      maintenant: () => 0
    })
    expect((await lecteur.lire()).collegues.map((c) => c.poste)).toEqual(['jdupont'])
    poste = 'jdupont'
    expect((await lecteur.lire()).collegues.map((c) => c.poste)).toEqual(['ancien-nom'])
  })
})
