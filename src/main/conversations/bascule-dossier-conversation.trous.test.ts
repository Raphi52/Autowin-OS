import '../fichiers/disque-en-memoire.test-helpers'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ouvrir = vi.hoisted(() => vi.fn())
vi.mock('../copies/copie-de-tache', async (vrai) => ({
  ...(await vrai<object>()),
  ouvrirLaCopieDeTache: ouvrir
}))

const {
  annonceDeCopieOuverteALaPremiereEcriture,
  avertissementDossierConversation,
  copieNotee,
  copieOuTravailleLeFil,
  diagnostiqueDossierConversation,
  dossierDeLectureDuFil,
  dossierDeTravailDuTour,
  dossierDuFilOuvertPar,
  ecrireReglageCopieParFil,
  lireReglageCopieParFil,
  ouvrirLaCopieDuFilPourLeTour,
  preparerLeDossierDuTour,
  refusDossierDuTour,
  refuserTourSiDossierDisparu,
  revenirSiSaCopieADisparu
} = await import('./bascule-dossier-conversation')

const racines: string[] = []
afterEach(() => {
  vi.resetAllMocks()
  for (const racine of racines.splice(0)) rmSync(racine, { recursive: true, force: true })
})
const dossier = (): string => {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-trous-bascule-'))
  racines.push(racine)
  return racine
}
const oui = (): boolean => true
const non = (): boolean => false
const DEPOT = 'D:\\depot'
const COPIE = 'D:\\copies\\conv-1'
const notee = { chemin: COPIE, depot: DEPOT, dossierAvant: 'D:\\avant' }

describe('le dossier rangé sur la conversation', () => {
  it.each([
    [undefined, 'non-range', 'REPLI'],
    ['  ', 'non-range', 'REPLI'],
    ['Divers', 'libelle-non-absolu', 'REPLI'],
    [' D:\\depot ', 'deja-aligne', DEPOT],
    ['D:\\autre', 'bascule-requise', 'D:\\autre']
  ])('%j → %s', (range, motif, travail) => {
    expect(diagnostiqueDossierConversation(range, DEPOT, oui)).toBe(motif)
    expect(dossierDeTravailDuTour(range, 'REPLI', oui)).toBe(travail)
    expect(dossierDeLectureDuFil(range, 'REPLI', oui)).toBe(travail)
    expect(refusDossierDuTour(range, oui)).toBeNull()
  })

  it('disparu, il refuse le tour au lieu de travailler ailleurs ; la simple lecture se replie', () => {
    expect(diagnostiqueDossierConversation('D:\\x', DEPOT, non)).toBe('dossier-absent')
    expect(() => dossierDeTravailDuTour('D:\\x', DEPOT, non)).toThrow(/D:\\x\) a disparu/)
    expect(dossierDeLectureDuFil('D:\\x', DEPOT, non)).toBe(DEPOT)
    expect(dossierDeTravailDuTour('Divers', DEPOT, non)).toBe(DEPOT)
    const ecrits: string[] = []
    const ecrire = (raison: string): void => void ecrits.push(raison)
    expect(() => refuserTourSiDossierDisparu('D:\\x', ecrire, non)).toThrow(/a disparu/)
    expect(ecrits).toEqual([refusDossierDuTour('D:\\x', non)])
    refuserTourSiDossierDisparu('D:\\x', ecrire, oui)
    expect(ecrits).toHaveLength(1)
    const casse = (): never => {
      throw new Error('fil fermé')
    }
    expect(() => refuserTourSiDossierDisparu('D:\\x', casse, non)).toThrow(/a disparu/)
  })

  it('seuls un libellé et un dossier absent avertissent', () => {
    expect(avertissementDossierConversation('libelle-non-absolu', ' Divers ', DEPOT)).toContain(
      '« Divers »'
    )
    expect(avertissementDossierConversation('dossier-absent', 'D:\\x', DEPOT)).toContain(
      '(D:\\x) est introuvable'
    )
    for (const motif of ['bascule-requise', 'deja-aligne', 'non-range'] as const)
      expect(avertissementDossierConversation(motif, 'D:\\x', DEPOT)).toBeNull()
  })
})

describe('la copie notée sur un fil', () => {
  it('se lit entière ou pas du tout', () => {
    expect(copieNotee({ copieDuFil: notee })).toEqual(notee)
    expect(copieNotee({ copieDuFil: { chemin: COPIE, depot: DEPOT } })).toEqual({
      chemin: COPIE,
      depot: DEPOT
    })
    for (const copieDuFil of [
      undefined,
      null,
      {},
      { chemin: COPIE },
      { depot: DEPOT },
      { chemin: 'x', depot: DEPOT },
      { chemin: COPIE, depot: 'x' }
    ])
      expect(copieNotee({ copieDuFil })).toBeNull()
    expect(copieNotee(undefined)).toBeNull()
  })

  it('ne sert que si le fil y est rangé', () => {
    expect(copieOuTravailleLeFil({ projectPath: 'd:/copies/conv-1', copieDuFil: notee })).toEqual(
      notee
    )
    expect(copieOuTravailleLeFil({ projectPath: DEPOT, copieDuFil: notee })).toBeNull()
    expect(copieOuTravailleLeFil({ copieDuFil: notee })).toBeNull()
    expect(copieOuTravailleLeFil(undefined)).toBeNull()
  })

  it('disparue, le fil revient en arrière ; présente, rien ne bouge', () => {
    const revenir = vi.fn()
    const fil = { projectPath: COPIE, copieDuFil: notee }
    expect(revenirSiSaCopieADisparu(fil, revenir, oui)).toBe(false)
    expect(revenirSiSaCopieADisparu({ projectPath: DEPOT, copieDuFil: notee }, revenir, non)).toBe(
      false
    )
    expect(revenir).not.toHaveBeenCalled()
    expect(revenirSiSaCopieADisparu(fil, revenir, non)).toBe(true)
    expect(revenir).toHaveBeenCalledTimes(1)
  })

  it('un fil ouvert par un autre part du dépôt, jamais d’une copie interne', () => {
    const interne = 'D:\\p\\.autowin-data\\autowin-os\\copies-de-taches\\conv-2'
    expect(dossierDuFilOuvertPar({ projectPath: COPIE, copieDuFil: notee })).toBe(DEPOT)
    expect(dossierDuFilOuvertPar({ projectPath: ' D:\\autre ' })).toBe('D:\\autre')
    expect(dossierDuFilOuvertPar({ projectPath: ' ' })).toBeUndefined()
    expect(dossierDuFilOuvertPar({ projectPath: interne }, () => ' D:\\p ')).toBe('D:\\p')
    expect(dossierDuFilOuvertPar({ projectPath: interne }, () => interne)).toBeUndefined()
    expect(dossierDuFilOuvertPar({ projectPath: interne }, () => undefined)).toBeUndefined()
  })
})

describe('ouvrir la copie d’un fil', () => {
  const demander = (
    donnees: string,
    conversationId = 'conv-1'
  ): ReturnType<typeof ouvrirLaCopieDuFilPourLeTour> =>
    ouvrirLaCopieDuFilPourLeTour({ dossierDeDonnees: donnees, depot: DEPOT, conversationId })

  it('réussie, elle est rendue telle quelle', async () => {
    const ouverte = { ok: true, chemin: COPIE }
    ouvrir.mockResolvedValue(ouverte)
    expect(await demander(dossier())).toBe(ouverte)
    expect(ouvrir.mock.calls[0][0]).toMatchObject({
      tache: 'conv-1',
      sansDistant: true,
      depot: DEPOT
    })
    expect('enPleinTour' in ouvrir.mock.calls[0][0]).toBe(false)
  })

  it('une ancienne copie du même nom n’est jamais écrasée', async () => {
    const donnees = dossier()
    const { DOSSIER_DES_COPIES_DE_FIL } = await import('../../shared/copie-du-fil')
    mkdirSync(join(donnees, DOSSIER_DES_COPIES_DE_FIL, 'conv-1'), { recursive: true })
    expect(await demander(donnees)).toMatchObject({ ok: false, motif: 'dossier-occupe' })
    expect(ouvrir).not.toHaveBeenCalled()
  })

  it.each<[string, RegExp]>([
    ['dossier-occupe', /conv-1 existe déjà sans être la copie notée/],
    ['identifiant-invalide', /« conv-1 » ne peut pas nommer un dossier/],
    ['photo-impossible', /Impossible de photographier le code/],
    ['chemin-trop-long', /^brute$/],
    ['echec', /^brute$/]
  ])('refus « %s » : la raison est dite en clair', async (motif, dit) => {
    ouvrir.mockResolvedValue({ ok: false, motif, raison: 'brute' })
    const lu = await demander(dossier())
    expect(lu).toMatchObject({ ok: false, motif })
    expect((lu as { raison: string }).raison).toMatch(dit)
  })

  it('un chemin trop long donne sa longueur ; une panne imprévue reste un refus', async () => {
    ouvrir.mockResolvedValueOnce({ ok: false, motif: 'chemin-trop-long', raison: 'brute' })
    const lu = await demander(`D:\\${'x'.repeat(250)}`)
    expect((lu as { raison: string }).raison).toMatch(/ferait \d+ caractères/)
    ouvrir.mockRejectedValueOnce(new Error('git muet'))
    expect(await demander(dossier())).toEqual({ ok: false, motif: 'echec', raison: 'git muet' })
  })
})

describe('préparer le dossier d’un tour', () => {
  type Entree = Parameters<typeof preparerLeDossierDuTour>[0]
  const jouer = async (champs: Partial<Entree>) => {
    const passes: unknown[] = []
    const dits: string[] = []
    const revenir = vi.fn()
    const ouvrirCopie = vi.fn(async () => ({ ok: true, chemin: COPIE }) as never)
    const issue = await preparerLeDossierDuTour({
      fil: {},
      depotPartage: DEPOT,
      actif: true,
      publicationAuto: true,
      ouvrirCopie,
      passer: (copie) => void passes.push(copie),
      revenir,
      annoncer: (ligne) => void dits.push(ligne),
      dossierExiste: oui,
      ...champs
    })
    return { issue, passes, dits, revenir, ouvrirCopie }
  }
  const dedans = { projectPath: COPIE, copieDuFil: notee }

  it.each<[string, Partial<Entree>]>([
    ['sans fil', { fil: undefined }],
    ['sans dépôt', { depotPartage: null }],
    ['éteint, hors copie', { actif: false }],
    ['déjà dans sa copie', { fil: dedans }],
    ['rangé ailleurs', { fil: { projectPath: 'D:\\autre' } }],
    ['rangé sous un libellé', { fil: { projectPath: 'Divers' } }],
    ['rien à écrire', { rienAEcrire: true }]
  ])('ne change rien : %s', async (_, champs) => {
    const lu = await jouer(champs)
    expect(lu.issue).toBe('rien')
    expect([lu.passes, lu.dits]).toEqual([[], []])
    expect(lu.revenir).not.toHaveBeenCalled()
    expect(lu.ouvrirCopie).not.toHaveBeenCalled()
  })

  it('ouvre, passe dedans et le dit ; à la demande, il attend', async () => {
    const lu = await jouer({ fil: { projectPath: 'd:/depot' } })
    expect(lu.issue).toBe('ouverte')
    expect(lu.passes).toEqual([{ chemin: COPIE, depot: DEPOT }])
    expect(lu.dits).toEqual([
      expect.stringContaining('travaille maintenant dans sa propre copie de depot')
    ])
    const attend = await jouer({ aLaDemande: true })
    expect(attend.issue).toBe('a-la-demande')
    expect(attend.ouvrirCopie).not.toHaveBeenCalled()
  })

  it('reprend sa copie si elle existe encore et vient du même dépôt', async () => {
    const fil = { projectPath: DEPOT, copieDuFil: notee }
    const lu = await jouer({ fil })
    expect(lu.issue).toBe('reprise')
    expect(lu.passes).toEqual([{ chemin: COPIE, depot: DEPOT }])
    expect(lu.dits).toEqual([expect.stringContaining('reprend sa propre copie de depot')])
    expect((await jouer({ fil, dossierExiste: non })).issue).toBe('ouverte')
    const ailleurs = { projectPath: DEPOT, copieDuFil: { ...notee, depot: 'D:\\autre' } }
    expect((await jouer({ fil: ailleurs })).issue).toBe('ouverte')
  })

  it('éteint, il revient au dossier d’avant ; une ouverture refusée travaille dans le dossier partagé', async () => {
    const lu = await jouer({ actif: false, fil: dedans })
    expect(lu.issue).toBe('revenu')
    expect(lu.revenir).toHaveBeenCalledTimes(1)
    expect(lu.dits[0]).toContain('revient au dossier partagé D:\\avant')
    const sans = { projectPath: COPIE, copieDuFil: { chemin: COPIE, depot: DEPOT } }
    expect((await jouer({ actif: false, fil: sans })).dits[0]).toContain(`partagé ${DEPOT}`)
    const refusee = await jouer({
      ouvrirCopie: async () => ({ ok: false, motif: 'echec', raison: 'Disque plein.' }) as never
    })
    expect([refusee.issue, refusee.passes]).toEqual(['refusee', []])
    expect(refusee.dits[0]).toContain('Disque plein.')
  })
})

describe('l’annonce d’une copie ouverte en plein tour', () => {
  const dire = (repris?: string[], sansAuteur?: string[]): string =>
    annonceDeCopieOuverteALaPremiereEcriture(DEPOT, COPIE, true, repris, sansAuteur)

  it('nomme cinq fichiers au plus, compte les autres, et s’accorde', () => {
    const f = (n: number): string[] => Array.from({ length: n }, (_, i) => `f${i + 1}`)
    expect(dire()).not.toMatch(/déjà modifié|Plusieurs fils/)
    expect(dire(f(1))).toContain('le fichier f1 directement dans depot : la copie le reprend')
    expect(dire(f(2))).toContain('les 2 fichiers f1, f2 directement')
    expect(dire(f(5))).not.toContain('autre(s)')
    expect(dire(f(6))).toContain('f1, f2, f3, f4, f5 et 1 autre(s)')
    expect(dire([], ['g'])).toContain('Plusieurs fils ont pu écrire g pendant ce tour')
  })
})

describe('le réglage « une copie par fil »', () => {
  it('allumé par défaut, il se garde, et un fichier abîmé ne l’éteint pas', () => {
    const fichier = join(dossier(), 'reglages', 'copie.json')
    expect(lireReglageCopieParFil(fichier)).toBe(true)
    expect(ecrireReglageCopieParFil(false, fichier)).toBe(true)
    expect(lireReglageCopieParFil(fichier)).toBe(false)
    expect(ecrireReglageCopieParFil(true, fichier)).toBe(true)
    expect(lireReglageCopieParFil(fichier)).toBe(true)
    writeFileSync(fichier, '\ufeff{"actif":false}')
    expect(lireReglageCopieParFil(fichier)).toBe(false)
    for (const abime of ['{', 'null', '{}']) {
      writeFileSync(fichier, abime)
      expect(lireReglageCopieParFil(fichier), abime).toBe(true)
    }
    const bouche = join(dossier(), 'dossier')
    mkdirSync(bouche)
    expect(ecrireReglageCopieParFil(true, bouche)).toBe(false)
  })
})
