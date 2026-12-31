import { describe, expect, it, vi } from 'vitest'
import {
  autorisationsLuesDans,
  decouperArguments,
  decisionDeCommande,
  porteUnEnchainement
} from '../gardes/autorisation-commande'
import { arreterUnFil, MOTIF_MAX_ARRET_FIL, type DependancesArret } from './arreter-un-fil'
import { clip } from './conversation-window'
import {
  dossierDeduitDuPremierMessage,
  dossierDeduitParModele,
  RANGEMENT_CONFIANCE_MIN,
  rangerConversationSurLePremierMessage,
  type DepsRangementPremierMessage
} from './rangement-premier-message'

describe('un texte trop long se coupe', () => {
  it('au-delà de la limite seulement, et les blancs se resserrent', () => {
    expect(clip(' a  b\n c ', 5)).toBe('a b c')
    expect(clip('abcdef', 5)).toBe('abcde…')
    expect(clip('', 5)).toBe('')
  })
})

describe('arrêter un autre fil', () => {
  const deps = (champs: Partial<DependancesArret> = {}): DependancesArret => ({
    existe: () => true,
    tours: { abort: vi.fn(() => true) },
    couperLeRun: vi.fn(() => true),
    ...champs
  })
  const demande = { conversationId: ' conv-2 ', motif: ' doublon ' }

  it.each([
    [demande, '', /aucun fil d'origine/],
    [{ motif: 'x' }, 'conv-1', /conversationId absent/],
    [{ conversationId: 'conv-1', motif: 'x' }, 'conv-1', /ton propre fil/],
    [{ conversationId: 'conv-2', motif: '  ' }, 'conv-1', /motif absent/],
    [
      { conversationId: 'conv-2', motif: 'x'.repeat(MOTIF_MAX_ARRET_FIL + 1) },
      'conv-1',
      /301 caractères/
    ]
  ])('refusé, sans rien couper (%#)', (args, appelant, dit) => {
    const d = deps()
    expect(() => arreterUnFil(args, appelant, d)).toThrow(dit)
    expect(d.tours?.abort).not.toHaveBeenCalled()
    expect(d.couperLeRun).not.toHaveBeenCalled()
  })

  it('un fil inconnu est refusé ; un motif de la longueur limite est accepté', () => {
    expect(() => arreterUnFil(demande, 'conv-1', deps({ existe: () => false }))).toThrow(/inconnu/)
    const long = { conversationId: 'conv-2', motif: 'x'.repeat(MOTIF_MAX_ARRET_FIL) }
    expect(arreterUnFil(long, 'conv-1', deps()).tourCoupe).toBe(true)
  })

  it('coupe les deux travaux et dit exactement ce qui a été coupé', () => {
    const d = deps()
    const lu = arreterUnFil(demande, 'conv-1', d)
    expect(lu).toMatchObject({ fil: 'conv-2', tourCoupe: true, runCoupe: true })
    expect(lu.motif).toContain('doublon')
    expect(d.tours?.abort).toHaveBeenCalledWith('conv-2', lu.motif)
    expect(d.couperLeRun).toHaveBeenCalledWith('conv-2', lu.motif)
    expect(lu.detail).toContain('conv-2 arrêté : son tour et son run coupés.')
    const seul = arreterUnFil(demande, 'conv-1', deps({ couperLeRun: () => false }))
    expect(seul.detail).toContain('conv-2 arrêté : son tour coupé.')
  })

  it('quand rien n’a été coupé, il distingue « déjà arrêté », « non vérifié » et « continue seul »', () => {
    const rien = { tours: { abort: () => false }, couperLeRun: () => false }
    expect(arreterUnFil(demande, 'conv-1', deps(rien)).detail).toContain('déjà arrêté')
    const sansTours = arreterUnFil(demande, 'conv-1', deps({ ...rien, tours: undefined }))
    expect(sansTours).toMatchObject({ tourCoupe: false, runCoupe: false })
    expect(sansTours.detail).toContain('pas pu être vérifié')
    const suite = arreterUnFil(
      demande,
      'conv-1',
      deps({ ...rien, travailRepris: () => true, publicationEnVol: () => true })
    ).detail
    expect(suite).toMatch(/^Rien n’a été coupé dans conv-2\. Continue dans conv-2/)
    expect(suite).toContain('un run repris après un redémarrage et le contrôle et l’envoi')
  })
})

describe('le dossier que nomme le premier message', () => {
  const tous = (): boolean => true
  const DOSSIERS = ['D:\\Projets\\Horloge', 'D:\\Projets\\Meteo-Locale']

  it('le nom, même abrégé jusqu’à six lettres, sans accent ni casse', () => {
    const lire = (texte: string): string | null =>
      dossierDeduitDuPremierMessage(texte, DOSSIERS, 'D:\\Autre', tous)
    expect(lire('corrige l’HORLOGE')).toBe('D:\\Projets\\Horloge')
    expect(lire('la météo locale plante')).toBe('D:\\Projets\\Meteo-Locale')
    expect(lire('le horlog plante')).toBe('D:\\Projets\\Horloge')
    expect(lire('le horlo plante')).toBeNull()
    expect(lire('  ')).toBeNull()
  })

  it('le nom le plus long gagne ; à égalité, on ne devine pas', () => {
    const lire = (liste: string[], actif = ''): string | null =>
      dossierDeduitDuPremierMessage('répare horlogerie', liste, actif, tous)
    expect(lire(['D:\\a\\Horloge', 'D:\\a\\Horlogerie'])).toBe('D:\\a\\Horlogerie')
    expect(lire(['D:\\a\\Horlogerie', 'D:\\a\\Horloge'])).toBe('D:\\a\\Horlogerie')
    expect(lire(['D:\\a\\Horloge', 'D:\\b\\Horloge'])).toBeNull()
    expect(lire(['D:\\a\\Horloge', 'D:\\b\\Horloge', 'D:\\a\\Horlogerie'])).toBe(
      'D:\\a\\Horlogerie'
    )
    expect(lire(['D:\\a\\Horloge', 'd:\\A\\horloge'])).toBe('D:\\a\\Horloge')
    expect(lire(['D:\\a\\Horloge'], 'd:\\a\\horloge')).toBeNull()
  })

  it('un dossier absent, vide ou sans chemin complet est ignoré', () => {
    const liste = [undefined as never, ' ', 'Horloge', ' D:\\Projets\\Horloge ']
    expect(dossierDeduitDuPremierMessage('horloge', liste, '', tous)).toBe('D:\\Projets\\Horloge')
    expect(dossierDeduitDuPremierMessage('horloge', liste, '', () => false)).toBeNull()
  })
})

describe('le rangement proposé par le modèle', () => {
  const HORLOGE = 'D:\\Projets\\Horloge'
  const demander = (
    reponse: string | Error,
    champs: { dossiers?: string[]; categories?: string[]; message?: string } = {}
  ): { rendu: Promise<string | null>; envois: string[] } => {
    const envois: string[] = []
    const rendu = dossierDeduitParModele(
      champs.message ?? 'une question',
      champs.dossiers ?? [HORLOGE, HORLOGE, 'relatif', undefined as never],
      '',
      async (_, texte) => {
        envois.push(texte)
        if (reponse instanceof Error) throw reponse
        return reponse
      },
      () => true,
      champs.categories ?? ['Divers', ' Divers ', 'C:\\pas-un-libelle']
    )
    return { rendu, envois }
  }
  const dit = (rangement: unknown, confiance: unknown = 0.9): string =>
    `Voici : ${JSON.stringify({ rangement, confiance })} fin`

  it('le modèle reçoit chaque choix une seule fois, et sa réponse est rendue telle qu’elle est rangée', async () => {
    const { rendu, envois } = demander(dit('d:/projets/horloge'))
    expect(await rendu).toBe(HORLOGE)
    expect(JSON.parse(envois[0])).toEqual({
      premierMessage: 'une question',
      dossiers: [HORLOGE],
      categories: ['Divers']
    })
    expect(await demander(dit('divers')).rendu).toBe('Divers')
    expect(await demander(JSON.stringify({ dossier: HORLOGE, confiance: 1 })).rendu).toBe(HORLOGE)
    expect(await demander(dit(HORLOGE), { categories: ['Horloge'] }).rendu).toBe('Horloge')
  })

  it('la confiance minimale suffit, en dessous rien ne bouge', async () => {
    expect(await demander(dit(HORLOGE, RANGEMENT_CONFIANCE_MIN)).rendu).toBe(HORLOGE)
    expect(await demander(dit(HORLOGE, RANGEMENT_CONFIANCE_MIN - 0.01)).rendu).toBeNull()
    expect(await demander(dit(HORLOGE, 'forte')).rendu).toBeNull()
  })

  it('une réponse vide, inventée, abîmée ou un modèle en panne ne range rien', async () => {
    for (const reponse of [
      '',
      'rien',
      '{abîmé}',
      dit(''),
      dit(3),
      dit('D:\\Inventé'),
      new Error('panne')
    ])
      expect(await demander(reponse).rendu, String(reponse)).toBeNull()
  })

  it('sans choix possible ou sans texte, le modèle n’est pas dérangé', async () => {
    for (const champs of [{ dossiers: [], categories: [] }, { message: '  ' }]) {
      const { rendu, envois } = demander(dit(HORLOGE), champs)
      expect(await rendu).toBeNull()
      expect(envois).toEqual([])
    }
    expect(await demander(dit('Divers'), { dossiers: [] }).rendu).toBe('Divers')
  })
})

describe('ranger la conversation', () => {
  const HORLOGE = 'D:\\Projets\\Horloge'
  const banc = (
    champs: Partial<DepsRangementPremierMessage> = {}
  ): { lancer: () => Promise<string | null>; ranges: string[]; dits: string[] } => {
    const ranges: string[] = []
    const dits: string[] = []
    const deps: DepsRangementPremierMessage = {
      conversation: { messages: [{ role: 'user', content: 'corrige l’horloge' }] },
      dossiersConnus: [HORLOGE],
      dossierActif: 'D:\\Autre',
      ranger: (c) => void ranges.push(c),
      annoncer: (m) => void dits.push(m),
      existe: () => true,
      ...champs
    }
    return { lancer: () => rangerConversationSurLePremierMessage(deps), ranges, dits }
  }

  it('range et le dit une fois', async () => {
    const b = banc()
    expect(await b.lancer()).toBe(HORLOGE)
    expect(b.ranges).toEqual([HORLOGE])
    expect(b.dits).toHaveLength(1)
    expect(b.dits[0]).toContain("Je la range là et j'y travaille")
  })

  it.each<Partial<DepsRangementPremierMessage>>([
    { conversation: null },
    { categorie: 'Divers' },
    { conversation: { projectPath: 'D:\\x', messages: [{ role: 'user', content: 'horloge' }] } },
    { conversation: { messages: [] } },
    { conversation: { messages: [{ role: 'user', content: 3 }] } },
    { conversation: { messages: [{ role: 'user', content: ' ' }] } },
    {
      conversation: {
        messages: [
          { role: 'user', content: 'a' },
          { role: 'user', content: 'horloge' }
        ]
      }
    },
    { dossiersConnus: [] },
    { toujoursNonRangee: () => false }
  ])('ne touche à rien (%#)', async (champs) => {
    const b = banc(champs)
    expect(await b.lancer()).toBeNull()
    expect([b.ranges, b.dits]).toEqual([[], []])
  })

  it('pendant un tour, le changement de dossier attend sa fin, même en échec', async () => {
    let finir: (e: Error) => void = () => undefined
    const finDuTour = new Promise((_, rejeter) => (finir = rejeter))
    const b = banc({ finDuTour, toujoursNonRangee: () => true })
    const rendu = b.lancer()
    await new Promise((r) => setImmediate(r))
    expect(b.ranges).toEqual([])
    finir(new Error('coupé'))
    expect(await rendu).toBe(HORLOGE)
    expect(b.dits[0]).toContain('cette première réponse a travaillé dans D:\\Autre')
  })

  it('une catégorie se range tout de suite, le dossier de travail ne change pas', async () => {
    const b = banc({
      categoriesConnues: ['Divers'],
      finDuTour: new Promise(() => undefined),
      demanderAuModele: async () => '{"rangement":"Divers","confiance":1}'
    })
    expect(await b.lancer()).toBe('Divers')
    expect(b.dits[0]).toContain('Le dossier de travail ne change pas')
  })

  it('le dossier déjà ouvert se note sans annonce ; un rangement en échec ne rend rien', async () => {
    const modele = async (): Promise<string> => JSON.stringify({ rangement: HORLOGE, confiance: 1 })
    const deja = banc({ dossierActif: HORLOGE, demanderAuModele: modele })
    expect(await deja.lancer()).toBe(HORLOGE)
    expect([deja.ranges, deja.dits]).toEqual([[HORLOGE], []])
    const rate = banc({
      ranger: () => {
        throw new Error('refusé')
      }
    })
    expect(await rate.lancer()).toBeNull()
    expect(rate.dits).toEqual([])
  })
})

describe('lancer une commande tapée dans le chat', () => {
  it('les mots se découpent comme dans un terminal', () => {
    expect(decouperArguments(`  a "b c"  d'e f'g "" "l'x"`)).toEqual([
      'a',
      'b c',
      'de fg',
      '',
      "l'x"
    ])
    expect(decouperArguments('')).toEqual([])
  })

  it('un enchaînement se voit hors des guillemets seulement', () => {
    for (const ligne of ['a; b', 'a | b', 'a && b', 'a > b', 'a $(b)', 'a `b`', 'a "x" ; b'])
      expect(porteUnEnchainement(ligne), ligne).toBe(true)
    for (const ligne of ['a b', 'a "x; y"', "a 'x | y'"])
      expect(porteUnEnchainement(ligne)).toBe(false)
  })

  it('la décision nomme le programme, et refuse l’enchaînement ou un nom douteux', () => {
    expect(decisionDeCommande('C:\\outils\\Git.exe status', [])).toEqual({
      autorise: true,
      binaire: 'git'
    })
    expect(decisionDeCommande('  ', [])).toEqual({
      autorise: false,
      motif: 'aucune commande à lancer'
    })
    expect(decisionDeCommande('git status; ls', [])).toMatchObject({
      autorise: false,
      binaire: 'git'
    })
    expect(decisionDeCommande('gît status', [])).toMatchObject({ autorise: false, binaire: 'gît' })
  })

  it('les autorisations se lisent dans les messages ; « tout » n’est pas un programme', () => {
    expect(
      autorisationsLuesDans(['Autorise les commandes npm', 'autorise la commande gh'])
    ).toEqual({
      general: false,
      binaires: ['npm', 'gh']
    })
    expect(autorisationsLuesDans(['autorise tout'])).toEqual({ general: true, binaires: [] })
    expect(autorisationsLuesDans(['autorise toutes les commandes'])).toEqual({
      general: true,
      binaires: []
    })
    expect(autorisationsLuesDans(['autorise les autres'])).toEqual({ general: false, binaires: [] })
    expect(autorisationsLuesDans([])).toEqual({ general: false, binaires: [] })
  })
})
