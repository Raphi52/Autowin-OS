import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Le ménage des copies de travail, geste par geste, avec les gestes git et l’historique doublés : seul
 * compte ici QUI est supprimé, gardé, repris ou signalé. Le vrai dépôt : `menage-des-copies-de-fil.test.ts`.
 */
const copies = vi.hoisted(() => ({
  autreDepot: vi.fn(),
  entrer: vi.fn(),
  mettreEnAttente: vi.fn(),
  oublier: vi.fn(),
  coupees: vi.fn(),
  retirer: vi.fn(),
  solder: vi.fn(),
  tourEngage: vi.fn(),
  enAttente: vi.fn()
}))
const historique = vi.hoisted(() => ({ ramener: vi.fn(), ranger: vi.fn() }))
vi.mock('../copies/copie-de-tache', async (vrai) => ({
  ...(await vrai<object>()),
  copieDUnAutreDepot: copies.autreDepot,
  entrerLeTravailDeLaCopie: copies.entrer,
  mettreLEnvoiCoupeEnAttente: copies.mettreEnAttente,
  oublierLEnvoiEngage: copies.oublier,
  reprendreLesSuppressionsCoupees: copies.coupees,
  retirerLaCopieDeTache: copies.retirer,
  solderUneEntreeSansObjet: copies.solder,
  tourDeLEnvoiEngage: copies.tourEngage,
  uneEntreeEstEnAttente: copies.enAttente
}))
vi.mock('../store/historique-cli-copie', async (vrai) => ({
  ...(await vrai<object>()),
  ramenerLesSessionsDUneCopie: historique.ramener,
  rangerHistoriqueCliDUneCopie: historique.ranger
}))

const modules = vi.hoisted(() => ({ refus: undefined as string | undefined }))
vi.mock('../store/dependances-copie-agent', async (vrai) => {
  const reel = await vrai<typeof import('../store/dependances-copie-agent')>()
  return {
    ...reel,
    delierLesDependances: (copie: string) =>
      modules.refus ? { fait: 'echec', raison: modules.refus } : reel.delierLesDependances(copie)
  }
})

const { PREFIXE_EN_CREATION, PREFIXE_ENTREE_EN_ATTENTE } = await import('../copies/copie-de-tache')
const { racineDesCopiesDeTaches } = await import('../copies/chemins-de-copies')
const menage = await import('./menage-des-copies-de-fil')
const {
  AGE_MIN_COPIE_SANS_FIL_MS,
  CALME_AVANT_MENAGE_MS,
  PREFIXE_A_SUPPRIMER,
  decisionPourLaCopie,
  menageDesCopiesDeFil,
  menageDesCopiesDeTaches,
  ouvertureSurLeDisque
} = menage
type Fil = Parameters<typeof decisionPourLaCopie>[0]['fils'][number]
type Entree = Parameters<typeof menageDesCopiesDeTaches>[0]

const MAINTENANT = Date.now() + 40 * 24 * 3_600_000
const FINI = MAINTENANT - CALME_AVANT_MENAGE_MS
const racines: string[] = []
beforeEach(() => {
  copies.autreDepot.mockReturnValue(false)
  copies.entrer.mockResolvedValue({ ok: true, etat: 'entree' })
  copies.mettreEnAttente.mockResolvedValue(undefined)
  copies.coupees.mockResolvedValue({ echecs: [] })
  copies.retirer.mockResolvedValue({ ok: true, etat: 'retiree' })
  copies.solder.mockResolvedValue(false)
  copies.tourEngage.mockReturnValue(undefined)
  copies.enAttente.mockReturnValue(false)
  historique.ramener.mockReturnValue({ echecs: [] })
  historique.ranger.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.resetAllMocks()
  for (const racine of racines.splice(0)) rmSync(racine, { recursive: true, force: true })
})

function banc(ids: string[] = ['conv-1']) {
  const donnees = mkdtempSync(join(tmpdir(), 'autowin-trous-menage-'))
  racines.push(donnees)
  const racine = racineDesCopiesDeTaches(donnees)
  const chemin = (nom: string): string => join(racine, nom)
  for (const id of ids) mkdirSync(chemin(id), { recursive: true })
  const fils: Fil[] = ids.map((id) => ({
    id,
    projectPath: chemin(id),
    copieDuFil: { chemin: chemin(id), dossierAvant: 'D:\\avant' },
    updatedAt: FINI
  }))
  const decroches: string[] = []
  const passe = (options: Partial<Entree> = {}): ReturnType<typeof menageDesCopiesDeTaches> =>
    menageDesCopiesDeTaches({
      dossierDeDonnees: donnees,
      depot: 'D:\\depot',
      lireFils: () => fils,
      tourEnCours: () => false,
      decrocher: (id) => void decroches.push(id),
      maintenant: () => MAINTENANT,
      racinesHistoriqueCli: () => ['R'],
      ...options
    })
  return { donnees, racine, chemin, fils, decroches, passe }
}
const VIDE = { supprimees: [], gardees: [], echecs: [] }

describe('décider du sort d’une copie', () => {
  const COPIE = 'D:\\donnees\\copies-de-taches\\conv-1'
  const lire = (champs: Partial<Parameters<typeof decisionPourLaCopie>[0]>): unknown =>
    decisionPourLaCopie({
      copie: COPIE,
      fils: [],
      tourEnCours: () => false,
      maintenant: MAINTENANT,
      ...champs
    })
  const fil = (champs: Partial<Fil> = {}): Fil => ({
    id: 'conv-1',
    projectPath: COPIE,
    copieDuFil: { chemin: COPIE },
    updatedAt: FINI,
    ...champs
  })

  it('sans fil : elle part à douze heures pile, pas avant, ni sans date connue', () => {
    const ouverteA = MAINTENANT - AGE_MIN_COPIE_SANS_FIL_MS
    expect(lire({ ouverteA })).toEqual({ supprimer: true, filDuNom: 'conv-1', aDecrocher: [] })
    expect(lire({ ouverteA: ouverteA + 1 })).toMatchObject({ supprimer: false })
    expect(lire({})).toMatchObject({ supprimer: false })
    expect(lire({ copie: 'D:\\ailleurs\\conv-1', ouverteA })).toMatchObject({
      supprimer: false,
      raison: 'ce n’est pas une copie de fil'
    })
  })

  it('avec son fil : elle part quand il est calme depuis une heure pile', () => {
    expect(lire({ fils: [fil()] })).toEqual({
      supprimer: true,
      filDuNom: 'conv-1',
      aDecrocher: ['conv-1']
    })
    expect(lire({ fils: [fil({ updatedAt: FINI + 1 })] })).toMatchObject({
      raison: 'conv-1 n’est pas fini'
    })
    expect(lire({ fils: [fil({ updatedAt: FINI + 1 })], calmeMs: 10 })).toMatchObject({
      supprimer: true
    })
    expect(lire({ fils: [fil()], tourEnCours: () => true })).toMatchObject({
      raison: 'conv-1 a un tour en cours'
    })
  })

  it('un fil revenu ailleurs ne se décroche pas, un fil rangé là sans copie la retient', () => {
    expect(lire({ fils: [fil({ projectPath: 'D:\\depot' })] })).toMatchObject({
      supprimer: true,
      aDecrocher: []
    })
    for (const copieDuFil of [undefined, { chemin: 3 }, { chemin: 'D:\\autre' }])
      expect(lire({ fils: [fil({ copieDuFil })] })).toMatchObject({
        supprimer: false,
        raison: 'conv-1 y est rangé sans que ce soit sa copie'
      })
  })

  it('la date d’ouverture se lit sur le disque, absente si le dossier n’est plus là', () => {
    const b = banc()
    expect(ouvertureSurLeDisque(b.chemin('conv-1'))).toBeGreaterThan(0)
    expect(ouvertureSurLeDisque(b.chemin('conv-9'))).toBeUndefined()
  })
})

describe('le ménage des copies de tâches', () => {
  it('retire la copie finie, range son historique, puis décroche son fil', async () => {
    const b = banc()
    expect(await b.passe()).toEqual({ ...VIDE, supprimees: [b.chemin('conv-1')] })
    expect(b.decroches).toEqual(['conv-1'])
    expect(copies.retirer).toHaveBeenCalledWith(expect.objectContaining({ tache: 'conv-1' }))
    expect(historique.ramener).toHaveBeenCalledWith({
      copie: b.chemin('conv-1'),
      dossierAvant: 'D:\\avant',
      racines: ['R']
    })
    expect(historique.ranger).toHaveBeenCalledWith({
      copie: b.chemin('conv-1'),
      racines: ['R'],
      jour: new Date(MAINTENANT).toISOString().slice(0, 10)
    })
  })

  it('sans dossier d’avant noté, l’historique revient au dépôt ; sans copie notée, il ne bouge pas', async () => {
    const b = banc()
    b.fils[0].copieDuFil = { chemin: b.chemin('conv-1'), dossierAvant: '' }
    await b.passe()
    expect(historique.ramener.mock.calls[0][0].dossierAvant).toBe('D:\\depot')
    historique.ramener.mockClear()
    b.fils.splice(0)
    expect((await b.passe()).supprimees).toHaveLength(1)
    expect(historique.ramener).not.toHaveBeenCalled()
  })

  it('une session qui n’a pas pu être reposée est signalée, et son historique reste', async () => {
    const b = banc()
    historique.ramener.mockReturnValue({ echecs: ['R\\session'] })
    expect((await b.passe()).echecs).toEqual([
      { chemin: 'R\\session', raison: expect.stringContaining('session non posée') }
    ])
    expect(historique.ranger).not.toHaveBeenCalled()
  })

  it('ne touche ni aux noms réservés, ni aux inconnus, ni à la copie d’un autre dépôt', async () => {
    const b = banc([])
    for (const nom of [
      `${PREFIXE_A_SUPPRIMER}conv-1`,
      `${PREFIXE_EN_CREATION}conv-2`,
      `${PREFIXE_ENTREE_EN_ATTENTE}conv-3`,
      'notes diverses'
    ])
      mkdirSync(b.chemin(nom), { recursive: true })
    expect(await b.passe()).toEqual(VIDE)
    mkdirSync(b.chemin('conv-4'))
    copies.autreDepot.mockReturnValue(true)
    expect(await b.passe()).toEqual(VIDE)
    expect(copies.retirer).not.toHaveBeenCalled()
  })

  it('une copie gardée dit pourquoi, et rien n’est tenté', async () => {
    const b = banc()
    b.fils[0].updatedAt = FINI + 1
    expect(await b.passe()).toEqual({
      ...VIDE,
      gardees: [{ chemin: b.chemin('conv-1'), raison: 'conv-1 n’est pas fini' }]
    })
    expect(copies.retirer).not.toHaveBeenCalled()
    expect(b.decroches).toEqual([])
  })

  it('un retrait refusé la garde, un retrait raté est un échec, un retrait sans objet se tait', async () => {
    const b = banc()
    const chemin = b.chemin('conv-1')
    copies.retirer.mockResolvedValueOnce({ ok: false, motif: 'utilisee', raison: 'occupée' })
    expect(await b.passe()).toEqual({ ...VIDE, gardees: [{ chemin, raison: 'occupée' }] })
    copies.retirer.mockResolvedValueOnce({ ok: false, motif: 'echec', raison: 'verrou' })
    expect(await b.passe()).toEqual({ ...VIDE, echecs: [{ chemin, raison: 'verrou' }] })
    copies.retirer.mockResolvedValueOnce({ ok: true, etat: 'absente' })
    expect(await b.passe()).toEqual(VIDE)
    expect(b.decroches).toEqual([])
  })

  it('juste avant de retirer, tout fil revenu dans la copie la bloque', async () => {
    const b = banc()
    let actif = false
    const bloquants: string[][] = []
    copies.retirer.mockImplementation(async ({ tachesQuiLUtilisent }) => {
      const relire = (): void => void bloquants.push(tachesQuiLUtilisent())
      relire()
      actif = true
      relire()
      actif = false
      b.fils[0].updatedAt = FINI + 1
      relire()
      b.fils[0].updatedAt = FINI
      b.fils.push({ ...b.fils[0], id: 'conv-7' })
      b.fils.push({ ...b.fils[0], id: 'conv-8', projectPath: 'D:\\x', copieDuFil: undefined })
      relire()
      return { ok: true, etat: 'absente' }
    })
    await b.passe({ tourEnCours: () => actif })
    expect(bloquants).toEqual([[], ['conv-1'], ['conv-1'], ['conv-7']])
  })

  it('après le retrait, un fil reparti ou en plein tour ne se décroche pas', async () => {
    const b = banc()
    let retiree = false
    copies.retirer.mockImplementation(async () => {
      retiree = true
      return { ok: true, etat: 'retiree' }
    })
    await b.passe({ tourEnCours: () => retiree })
    expect(b.decroches).toEqual([])
    retiree = false
    copies.retirer.mockImplementation(async () => {
      b.fils[0] = { ...b.fils[0], projectPath: 'D:\\depot', copieDuFil: undefined }
      return { ok: true, etat: 'retiree' }
    })
    await b.passe()
    expect(b.decroches).toEqual([])
  })

  it('les suppressions coupées reprennent d’abord, et leurs échecs remontent', async () => {
    const b = banc([])
    const echec = { chemin: 'x', raison: 'y' }
    copies.coupees.mockResolvedValue({ echecs: [echec] })
    expect(await b.passe()).toEqual({ ...VIDE, echecs: [echec] })
    expect(await b.passe({ reprisesSeules: true })).toEqual(VIDE)
    writeFileSync(b.racine, 'pas un dossier')
    const bouche = await b.passe({ reprisesSeules: true })
    expect(bouche.echecs).toMatchObject([{ chemin: b.racine }])
  })
})

describe('un envoi coupé par un arrêt de l’app', () => {
  const envois = (dernier?: string) => ({
    enCours: vi.fn(() => false),
    dernierTour: vi.fn(() => dernier),
    retenir: vi.fn(async () => undefined)
  })

  it('le même tour est remis en attente ; un tour plus récent retient l’ancien, puis l’oublie', async () => {
    const b = banc()
    copies.tourEngage.mockReturnValue('t1')
    const meme = envois('t1')
    await b.passe({ envoisCoupes: meme })
    expect(copies.mettreEnAttente).toHaveBeenCalledWith(
      expect.objectContaining({ tache: 'conv-1' })
    )
    expect(meme.retenir).not.toHaveBeenCalled()
    copies.mettreEnAttente.mockClear()
    const autre = envois('t2')
    await b.passe({ envoisCoupes: autre, reprisesSeules: true })
    expect(autre.retenir).not.toHaveBeenCalled()
    await b.passe({ envoisCoupes: autre })
    expect(copies.mettreEnAttente).not.toHaveBeenCalled()
    expect(autre.retenir).toHaveBeenCalledWith('conv-1', 't1')
    expect(copies.oublier).toHaveBeenCalledWith(b.donnees, 'conv-1')
  })

  it('rien n’est repris sans envoi engagé, pendant un envoi, ou pendant un tour', async () => {
    const b = banc()
    const sans = envois('t1')
    await b.passe({ envoisCoupes: sans })
    copies.tourEngage.mockReturnValue('t1')
    await b.passe({ envoisCoupes: { ...sans, enCours: () => true } })
    await b.passe({ envoisCoupes: sans, tourEnCours: () => true })
    b.fils[0] = { ...b.fils[0], id: 'conv-5' }
    await b.passe({ envoisCoupes: sans, tourEnCours: (id) => id === 'conv-5' })
    expect(copies.mettreEnAttente).not.toHaveBeenCalled()
    expect(sans.retenir).not.toHaveBeenCalled()
  })

  it('une reprise en échec est signalée, et la copie n’est pas retirée', async () => {
    const b = banc()
    copies.tourEngage.mockReturnValue('t1')
    copies.mettreEnAttente.mockRejectedValue(new Error('git muet'))
    expect(await b.passe({ envoisCoupes: envois('t1') })).toEqual({
      ...VIDE,
      echecs: [{ chemin: b.chemin('conv-1'), raison: 'envoi coupé non repris : git muet' }]
    })
    expect(copies.retirer).not.toHaveBeenCalled()
  })

  it('la passe des reprises seules ne regarde que les envois engagés, et ne retire rien', async () => {
    const b = banc(['conv-1', 'conv-2'])
    copies.tourEngage.mockImplementation((_: string, nom: string) =>
      nom === 'conv-2' ? 't' : undefined
    )
    copies.enAttente.mockReturnValue(true)
    const annoncer = vi.fn()
    const lu = await b.passe({
      reprisesSeules: true,
      annoncerLaReprise: annoncer,
      preparerReprise: async () => ({ controler: vi.fn() as never })
    })
    expect(lu).toEqual(VIDE)
    expect(annoncer.mock.calls).toEqual([['conv-2']])
    expect(copies.retirer).not.toHaveBeenCalled()
  })
})

describe('un travail en attente d’entrer', () => {
  const preparer = async (): Promise<{ controler: never }> => ({ controler: 'C' as never })

  it('entre après contrôle, s’annonce une fois, et la reprise se referme', async () => {
    const b = banc()
    copies.enAttente.mockReturnValue(true)
    const finir = vi.fn()
    const annoncer = vi.fn()
    const lu = await b.passe({
      preparerReprise: preparer,
      annoncerLaReprise: annoncer,
      suivreLaReprise: () => finir,
      titreDuCommit: (tache, fichiers) => `${tache}:${fichiers.length}`
    })
    expect(lu.supprimees).toEqual([b.chemin('conv-1')])
    expect(annoncer.mock.calls).toEqual([['conv-1']])
    expect(finir).toHaveBeenCalledTimes(1)
    const demande = copies.entrer.mock.calls[0][0]
    expect(demande).toMatchObject({ reprise: true, controler: 'C', tache: 'conv-1' })
    expect(demande.messageDuCommit(['a', 'b'])).toBe('conv-1:2')
    copies.entrer.mockResolvedValue({ ok: true, etat: 'rien' })
    await b.passe({ preparerReprise: preparer, annoncerLaReprise: annoncer })
    expect(annoncer).toHaveBeenCalledTimes(1)
    expect('messageDuCommit' in copies.entrer.mock.calls[1][0]).toBe(false)
  })

  it('une attente sans objet se solde sans rien rejouer ; une relecture ratée garde la copie', async () => {
    const b = banc()
    copies.enAttente.mockReturnValue(true)
    copies.solder.mockResolvedValueOnce(true)
    expect((await b.passe()).supprimees).toHaveLength(1)
    expect(copies.entrer).not.toHaveBeenCalled()
    copies.solder.mockRejectedValueOnce(new Error('git muet'))
    expect(await b.passe()).toEqual({
      ...VIDE,
      echecs: [{ chemin: b.chemin('conv-1'), raison: 'attente non relue : git muet' }]
    })
  })

  it.each([
    [undefined, 'Reprise sans contrôles, travail conservé.'],
    [async () => ({ refus: 'tests rouges', controler: vi.fn() as never }), 'tests rouges']
  ])('sans contrôle valable, le travail est conservé (%#)', async (preparerReprise, raison) => {
    const b = banc()
    copies.enAttente.mockReturnValue(true)
    const finir = vi.fn()
    expect(await b.passe({ preparerReprise, suivreLaReprise: () => finir })).toEqual({
      ...VIDE,
      gardees: [{ chemin: b.chemin('conv-1'), raison }]
    })
    expect(finir).toHaveBeenCalledTimes(1)
    expect(copies.entrer).not.toHaveBeenCalled()
  })

  it('refusé à l’entrée : gardé, ou en échec, selon le motif ; jamais retiré', async () => {
    const b = banc()
    copies.enAttente.mockReturnValue(true)
    const refus = { chemin: b.chemin('conv-1'), raison: 'conflit' }
    copies.entrer.mockResolvedValueOnce({ ok: false, motif: 'conflit', raison: 'conflit' })
    expect(await b.passe({ preparerReprise: preparer })).toEqual({ ...VIDE, gardees: [refus] })
    copies.entrer.mockResolvedValueOnce({ ok: false, motif: 'echec', raison: 'conflit' })
    expect(await b.passe({ preparerReprise: preparer })).toEqual({ ...VIDE, echecs: [refus] })
    expect(copies.retirer).not.toHaveBeenCalled()
    expect(existsSync(b.chemin('conv-1'))).toBe(true)
  })
})

describe('le retrait d’une copie de fil finie', () => {
  const passe = (): {
    copie: string
    decrochee: string
    bilan: ReturnType<typeof menageDesCopiesDeFil>
  } => {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-retrait-'))
    racines.push(racine)
    const copie = join(racine, 'copies-de-fil', 'conv-9')
    mkdirSync(join(copie, '.git'), { recursive: true })
    writeFileSync(join(copie, 'a.txt'), 'a')
    const bilan = menageDesCopiesDeFil({
      dossierDesRetours: join(racine, 'absent'),
      dossierDesCopiesDeFil: join(racine, 'copies-de-fil'),
      depot: racine,
      lireFils: () => [
        { id: 'conv-9', updatedAt: 0, projectPath: copie, copieDuFil: { chemin: copie } }
      ],
      tourEnCours: () => false,
      decrocher: () => undefined,
      maintenant: () => MAINTENANT,
      racinesHistoriqueCli: () => [],
      runGit: async () => 'a'.repeat(40)
    })
    return {
      copie,
      decrochee: join(racine, 'copies-de-fil', `${PREFIXE_A_SUPPRIMER}conv-9`),
      bilan
    }
  }

  // Effacer l’arbre avec sa jonction viderait les modules du dépôt, partagés par toutes les copies.
  it('n’efface rien si la jonction des modules n’a pas pu être retirée, et le dit', async () => {
    modules.refus = 'jonction tenue'
    const { decrochee, bilan } = passe()
    expect(await bilan).toEqual({
      supprimees: [],
      gardees: [],
      echecs: [{ chemin: decrochee, raison: 'jonction des modules : jonction tenue' }]
    })
    expect(existsSync(join(decrochee, 'a.txt'))).toBe(true)
  })

  it('l’efface une fois la jonction partie', async () => {
    modules.refus = undefined
    const { copie, decrochee, bilan } = passe()
    expect(await bilan).toEqual({ supprimees: [copie], gardees: [], echecs: [] })
    expect(existsSync(decrochee)).toBe(false)
  })
})
