// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { choisirCollegue, lireCollegueChoisi } from './chat-collegue-choisi'
import { etat, fauxCtx, monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'
import { useListeDesConversations, type ListeDesConversationsCtx } from './chat-view-liste'
import { texteFil, type AppNotice } from './chat-view-outils'
import type { Conv } from './chat-view-types'
import { ecrireDossiersRetires } from './dossiers-du-chat'
import {
  texteDeLaCopie,
  texteDeLEnvoi,
  texteDeLExport,
  texteDeLImport,
  texteIndisponible
} from './export-de-fil'

const fil = (id: string, plus: Partial<Conv> = {}): Conv =>
  ({ id, title: `Titre ${id}`, provider: 'claude', updatedAt: 1000, messages: [], ...plus }) as Conv

let demonter: (() => void) | undefined

/** La liste seule, avec de vrais états pour ce qu'elle écrit. */

const monter = async (
  api: Record<string, unknown> = {},
  plus: Partial<ListeDesConversationsCtx> = {}
) => {
  poserPont(api)
  const avis = etat<AppNotice | null>(null)
  const dossiers = etat<string[]>([])
  const refreshConvs = vi.fn(() => Promise.resolve())
  const loadConv = vi.fn(() => Promise.resolve())
  const rangerDans = vi.fn(() => Promise.resolve())
  const convs = plus.convs ?? []
  const base = fauxCtx<ListeDesConversationsCtx>({
    active: undefined,
    activeId: null,
    activeDirectiveReceiptsByMessage: new Map(),
    appNotice: null,
    busy: false,
    busyConversations: new Set(),
    conversationDateOrder: 'desc',
    conversationHits: convs.map((conversation) => ({ conversation, matchedIn: 'all' })),
    conversationsVues: {} as never,
    convQuery: '',
    convSelectionMode: false,
    convStatusFilter: 'toutes',
    convViewMode: 'list',
    correspondancesContenu: new Map(),
    dossierParDefaut: '',
    groupesReplies: {},
    isActive: false,
    langue: 'fr',
    liveRuns: {},
    messages: [],
    mosaicIds: [],
    rechercheFilOuverte: false,
    runs: [],
    selectedConvIds: new Set(),
    showRuns: false,
    surviole: null,
    vueDesFils: 'projet',
    refreshConvs,
    loadConv: loadConv as never,
    rangerDans: rangerDans as never,
    setAppNotice: avis.poser as never,
    setDossiersMemorises: dossiers.poser as never,
    ...plus,
    convs,
    dossiersMemorises: plus.dossiersMemorises ?? []
  })
  const h = monterCrochet(() => useListeDesConversations(base))
  demonter = h.demonter
  await act(suites)
  return { ...h, base, avis, dossiers, refreshConvs, loadConv, rangerDans }
}

beforeEach(() => window.localStorage.clear())
afterEach(() => {
  demonter?.()
  demonter = undefined
  choisirCollegue(null)
  vi.restoreAllMocks()
})

type Vue = ReturnType<typeof useListeDesConversations>

describe('repères d’un fil : posés, impossibles ou en panne', () => {
  it.each([
    ['conversationsSetInactive', 'marquerInactive', 'statut.indisponible', 'statut.nonEnregistre'],
    ['conversationsSetPrive', 'marquerPrive', 'prive.indisponible', 'statut.nonEnregistre'],
    [
      'conversationsSetHighlight',
      'surligner',
      'surlignage.indisponible',
      'surlignage.nonEnregistre'
    ]
  ] as const)('%s', async (pont, geste, absent, panne) => {
    const poser = vi.fn(() => Promise.resolve())
    const bon = await monter({ [pont]: poser })
    await (bon.lire() as Vue)[geste]('c1', true)
    expect(poser).toHaveBeenCalledWith('c1', true)
    expect(bon.refreshConvs).toHaveBeenCalledTimes(1)
    expect(bon.avis.valeur).toBeNull()
    bon.demonter()

    const sans = await monter({})
    await sans.lire()[geste]('c1', true)
    expect(sans.avis.valeur?.text).toBe(texteFil(absent))
    expect(sans.refreshConvs).not.toHaveBeenCalled()
    sans.demonter()

    for (const erreur of [new Error('disque plein'), 'disque plein']) {
      const casse = await monter({ [pont]: () => Promise.reject(erreur) })
      await casse.lire()[geste]('c1', false)
      expect(casse.avis.valeur?.text).toBe(texteFil(panne, { raison: 'disque plein' }))
      expect(casse.refreshConvs).not.toHaveBeenCalled()
      casse.demonter()
    }
    demonter = undefined
  })
})

describe('exporter, importer, envoyer un fil', () => {
  it('sans le pont, chaque geste dit qu’il est indisponible', async () => {
    const h = await monter({})
    await h.lire().exporterFil('c1')
    expect(h.avis.valeur?.text).toBe(texteIndisponible('export'))
    await h.lire().importerFil()
    expect(h.avis.valeur?.text).toBe(texteIndisponible('import'))
    await h.lire().envoyerFilAUnCollegue('lea', 'Léa')
    expect(h.avis.valeur?.text).toBe(texteIndisponible('envoi'))
    await h.lire().importerChezMoi('lea', 'c1', 'Léa')
    expect(h.avis.valeur?.text).toBe(texteIndisponible('copie'))
  })

  it('une panne se dit avec sa raison, et rien ne s’ouvre', async () => {
    for (const erreur of [new Error('partage coupé'), 'partage coupé']) {
      const refus = (): Promise<never> => Promise.reject(erreur)
      const h = await monter({
        filsExporter: refus,
        filsImporter: refus,
        filsEnvoyerAUnCollegue: refus,
        filDUnCollegueImporter: refus
      })
      const rate = { ok: false, raison: 'partage coupé' } as const
      await h.lire().exporterFil('c1')
      expect(h.avis.valeur?.text).toBe(texteDeLExport(rate))
      await h.lire().importerFil()
      expect(h.avis.valeur?.text).toBe(texteDeLImport(rate))
      await h.lire().envoyerFilAUnCollegue('lea', 'Léa')
      expect(h.avis.valeur?.text).toBe(texteDeLEnvoi(rate, 'Léa'))
      await h.lire().importerChezMoi('lea', 'c1', 'Léa')
      expect(h.avis.valeur?.text).toBe(texteDeLaCopie(rate, 'Léa'))
      expect(h.refreshConvs).not.toHaveBeenCalled()
      expect(h.loadConv).not.toHaveBeenCalled()
      h.demonter()
    }
    demonter = undefined
  })

  it('un geste annulé ne dit rien', async () => {
    const h = await monter({ filsExporter: () => Promise.resolve({ ok: false, raison: 'annulé' }) })
    await h.lire().exporterFil('c1')
    expect(h.avis.valeur).toBeNull()
  })

  it('un import réussi relit la liste et ouvre son fil de départ ; introuvable, rien ne s’ouvre', async () => {
    const recu = { ok: true, depart: 'c2', fils: 1, poste: 'P', code: 'inconnu' }
    const conversations = vi.fn(() => Promise.resolve([fil('c1'), fil('c2')]))
    const h = await monter({ filsImporter: () => Promise.resolve(recu), conversations })
    await h.lire().importerFil()
    expect(h.avis.valeur?.text).toBe(texteDeLImport(recu as never))
    expect(h.refreshConvs).toHaveBeenCalledTimes(1)
    expect(h.loadConv).toHaveBeenCalledWith(expect.objectContaining({ id: 'c2' }))
    conversations.mockResolvedValue([fil('c1')])
    await h.lire().importerFil()
    expect(h.loadConv).toHaveBeenCalledTimes(1)
  })

  it('« importer chez moi » revient à ma liste et ouvre la copie', async () => {
    const recu = { ok: true, id: 'c3', titre: 'T', messages: 4 }
    const h = await monter({
      filDUnCollegueImporter: vi.fn(() => Promise.resolve(recu)),
      conversations: () => Promise.resolve([fil('c1'), fil('c3')])
    })
    act(() => choisirCollegue('lea'))
    await act(() => h.lire().importerChezMoi('lea', 'c1', 'Léa'))
    expect(h.avis.valeur?.text).toBe(texteDeLaCopie(recu as never, 'Léa'))
    expect(lireCollegueChoisi().compte).toBeNull()
    expect(h.refreshConvs).toHaveBeenCalledTimes(1)
    expect(h.loadConv).toHaveBeenCalledWith(expect.objectContaining({ id: 'c3' }))
  })

  it('un envoi réussi nomme le collègue', async () => {
    const recu = { ok: true, id: 'x', titre: 'T', fils: 1 }
    const envoyer = vi.fn(() => Promise.resolve(recu))
    const h = await monter({ filsEnvoyerAUnCollegue: envoyer })
    await h.lire().envoyerFilAUnCollegue('lea', 'Léa')
    expect(envoyer).toHaveBeenCalledWith('lea')
    expect(h.avis.valeur?.text).toBe(texteDeLEnvoi(recu as never, 'Léa'))
  })
})

describe('ranger un fil, un lot de fils, ou le prochain fil', () => {
  it('un fil existant se range ; sans fil, le choix attend le prochain', async () => {
    const h = await monter()
    h.lire().appliquerRangement({ conv: fil('c1') }, 'D:\\projet')
    expect(h.rangerDans).toHaveBeenCalledWith('c1', 'D:\\projet')
    expect(h.base.setDossierNouveauFil).not.toHaveBeenCalled()
    h.lire().appliquerRangement({ conv: null }, 'D:\\projet')
    expect(h.base.memoriserDossier).toHaveBeenCalledWith('D:\\projet')
    expect(h.base.setDossierNouveauFil).toHaveBeenCalledWith('D:\\projet')
    h.lire().appliquerRangement({ conv: null }, null)
    expect(h.base.memoriserDossier).toHaveBeenCalledTimes(1)
    expect(h.base.setDossierNouveauFil).toHaveBeenLastCalledWith(null)
    expect(h.rangerDans).toHaveBeenCalledTimes(1)
  })

  it('un lot se range fil par fil, quitte la sélection et relit la liste une fois', async () => {
    const conversationsSetProject = vi.fn(() => Promise.resolve())
    const h = await monter({ conversationsSetProject })
    h.lire().appliquerRangement({ conv: null, ids: ['a', 'b'] }, 'D:\\projet')
    await suites()
    expect(conversationsSetProject.mock.calls).toEqual([
      ['a', 'D:\\projet'],
      ['b', 'D:\\projet']
    ])
    expect(h.base.memoriserDossier).toHaveBeenCalledWith('D:\\projet')
    expect(h.base.setConvSelectionMode).toHaveBeenCalledWith(false)
    expect(h.base.setSelectedConvIds).toHaveBeenCalledWith(new Set())
    expect(h.refreshConvs).toHaveBeenCalledTimes(1)
    h.lire().appliquerRangement({ conv: null, ids: ['a'] }, null)
    await suites()
    expect(h.base.memoriserDossier).toHaveBeenCalledTimes(1)
  })
})

describe('dossiers proposés', () => {
  it('les dossiers des fils entrent dans la liste, sauf ceux qu’on a retirés et les libellés', async () => {
    ecrireDossiersRetires(['D:\\retire'])
    const h = await monter(
      {},
      {
        convs: [
          fil('a', { projectPath: ' D:\\un ' }),
          fil('b', { projectPath: 'D:\\retire' }),
          fil('c', { projectPath: 'Mes idées' }),
          fil('d')
        ]
      }
    )
    expect(h.dossiers.valeur).toEqual(['D:\\un'])
  })

  it('les projets de claude.exe s’ajoutent, un retrait volontaire tient', async () => {
    ecrireDossiersRetires(['D:\\retire'])
    const h = await monter({
      dossiersClaudeCli: () => Promise.resolve(['D:\\deux', 'D:\\retire'])
    })
    expect(h.dossiers.valeur).toEqual(['D:\\deux'])
  })

  it('un profil illisible ou absent laisse la liste telle quelle', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = await monter({
      dossiersClaudeCli: () => Promise.reject(new Error('illisible')),
      dossierPersonnel: () => Promise.reject(new Error('illisible'))
    })
    expect(h.dossiers.valeur).toEqual([])
    expect(h.lire().dossierPersonnel).toBeNull()
    expect(h.lire().estDossierPersonnel('C:\\moi')).toBe(false)
  })

  it('le dossier personnel se reconnaît sans casse ni séparateur', async () => {
    const h = await monter({ dossierPersonnel: () => Promise.resolve(' C:\\Users\\moi ') })
    expect(h.lire().dossierPersonnel).toBe('C:\\Users\\moi')
    expect(h.lire().estDossierPersonnel('c:/users/MOI/')).toBe(true)
    expect(h.lire().estDossierPersonnel('C:\\Users')).toBe(false)
    expect(h.lire().estDossierPersonnel(null)).toBe(false)
  })

  it('dossiers et catégories : sans doublon ni vide, dans l’ordre alphabétique', async () => {
    const h = await monter(
      {},
      {
        dossiersMemorises: ['D:\\b', ' D:\\a ', 'D:\\a', ' '],
        convs: [
          fil('a', { categorie: 'Zoo' }),
          fil('b', { categorie: ' École ' }),
          fil('c', { categorie: ' ' }),
          fil('d', { categorie: 'Zoo' })
        ]
      }
    )
    expect(h.lire().dossiersConversations).toEqual(['D:\\a', 'D:\\b'])
    expect(h.lire().categoriesConnues).toEqual(['École', 'Zoo'])
  })
})

describe('fils de lots rangés sous leur chef', () => {
  const plans = [{ chef: 'chef', total: 2, actuel: true, lots: [{ fil: 'lot1', rang: 1 }] }]

  it('lit les plans, puis les relit à la demande ; une réponse dépassée est ignorée', async () => {
    const reponses: ((v: unknown) => void)[] = []
    const plansDeLots = vi.fn(() => new Promise((ok) => reponses.push(ok)))
    const h = await monter({ plansDeLots })
    expect(plansDeLots).toHaveBeenCalledWith('tous')
    h.lire().relirePlansRef.current()
    await act(async () => {
      reponses[1]!({ ok: true, plans })
      await suites()
      reponses[0]!({ ok: true, plans: [] })
      await suites()
    })
    expect(h.lire().liensDeLots.get('lot1')).toMatchObject({ chef: 'chef', rang: 1, total: 2 })
  })

  it('un refus ou une panne garde la liste et laisse une trace', async () => {
    const trace = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await monter({ plansDeLots: () => Promise.resolve({ ok: false, erreur: 'x' }) })
    expect(h.lire().liensDeLots.size).toBe(0)
    expect(trace).toHaveBeenCalledWith(expect.any(String), 'x')
    h.demonter()
    const g = await monter({ plansDeLots: () => Promise.reject(new Error('y')) })
    expect(g.lire().liensDeLots.size).toBe(0)
    expect(trace).toHaveBeenCalledTimes(2)
  })
})

describe('lignes de la liste et du fil', () => {
  const lignes = (h: Awaited<ReturnType<typeof monter>>, n: number): string => {
    const hote = document.createElement('div')
    const racine = createRoot(hote)
    act(() => racine.render(createElement('div', null, h.lire().rendreLignesListe(n) as ReactNode)))
    const texte = hote.textContent ?? ''
    act(() => racine.unmount())
    return texte
  }

  it('dessine autant de lignes que demandé ; un groupe replié n’en compte aucune, sauf en cherchant', async () => {
    const convs = [fil('a', { updatedAt: 3 }), fil('b', { updatedAt: 2 }), fil('c')]
    const h = await monter({}, { convs })
    expect(h.lire().lignesAffichables).toBe(3)
    const deux = lignes(h, 2)
    expect(deux).toContain('Titre a')
    expect(deux).toContain('Titre b')
    expect(deux).not.toContain('Titre c')
    h.demonter()
    const replie = await monter({}, { convs, groupesReplies: { divers: true } })
    expect(replie.lire().lignesAffichables).toBe(0)
    expect(lignes(replie, 3)).not.toContain('Titre a')
    replie.demonter()
    const cherche = await monter({}, { convs, groupesReplies: { divers: true }, convQuery: 'T' })
    expect(cherche.lire().lignesAffichables).toBe(3)
  })

  it('le fil rend une ligne par message, et compte les travaux ouverts', async () => {
    const messages = [
      { role: 'user', content: 'demande' },
      { role: 'assistant', status: 'completed', done: true, parts: [{ kind: 'text', text: 'ok' }] }
    ] as never
    const h = await monter(
      {},
      {
        messages,
        activeId: 'c1',
        runs: [{ summary: { status: 'open' } }, { summary: { status: 'closed' } }] as never
      }
    )
    expect(h.lire().filRendu).toHaveLength(2)
    expect(h.lire().openRunsCount).toBe(1)
    const avant = h.lire().filRendu
    h.redessiner()
    expect(h.lire().filRendu).toBe(avant)
  })

  it('l’avis de l’app s’affiche et se ferme', async () => {
    const h = await monter({}, { appNotice: { text: 'Bonjour' } })
    expect(renderToStaticMarkup(h.lire().avisApp!)).toContain('Bonjour')
    h.demonter()
    const sans = await monter()
    expect(sans.lire().avisApp).toBeNull()
  })
})

describe('trace relue et présence', () => {
  const ouvert = { isActive: true, activeId: 'c1', showRuns: true }

  it('la trace ne se lit que panneau ouvert, sur un fil, vue active', async () => {
    const causalTrace = vi.fn(() => Promise.resolve([]))
    for (const ferme of [{ showRuns: false }, { activeId: null }, { isActive: false }]) {
      const h = await monter({ causalTrace }, { ...ouvert, ...ferme })
      h.demonter()
    }
    expect(causalTrace).not.toHaveBeenCalled()
    await monter({ causalTrace }, ouvert)
    expect(causalTrace).toHaveBeenCalledWith('c1')
  })

  it('une trace illisible ne vide pas l’écran', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await monter({ causalTrace: () => Promise.reject(new Error('x')) }, ouvert)
    expect(h.lire().visibleLiveRuns).toEqual([])
  })

  it('l’app apprend les travaux en cours, même si son pont échoue', async () => {
    const pont = vi.fn()
    ;(globalThis as { api?: unknown }).api = { signalerRunsVivants: pont }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await monter({ signalerRunsVivants: pont })
    expect(pont).toHaveBeenCalledTimes(1)
    h.demonter()
    pont.mockImplementation(() => {
      throw new Error('fermé')
    })
    const g = await monter({ signalerRunsVivants: pont })
    expect(g.lire().openRunsCount).toBe(0)
  })
})
