import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promesseOuverte } from '../../shared/promesse-ouverte'
import { copieALaDemandeInscrite } from '../copies/copie-a-la-demande-app'
import { creerLeTourDuChat } from './chat-tour'

/**
 * L'ORDRE DU TOUR DE CHAT, joué pour de vrai : `creerLeTourDuChat` reçoit de faux voisins qui notent
 * leur passage dans `journal`. Ce que l'envoi décide ensuite est joué dans
 * `chat-tour.publication.test.ts`.
 */
const d = vi.hoisted(() => ({
  journal: [] as string[],
  /** Ce que la photo de publication a photographié, dans l'ordre. */
  photographies: [] as string[],
  inscrite: undefined as undefined | (() => Promise<unknown>),
  gestesFermes: vi.fn(),
  refuse: false,
  /** L'envoi interdit par une personne, relu à chaque lecture. */
  interdit: false,
  commitsPublies: vi.fn(async () => [] as unknown[]),
  /** Le tour est le retour d'un lot de plan. */
  lot: false,
  controlerLeLot: vi.fn(async (resultat: unknown, ...reste: unknown[]) => {
    void reste
    return resultat
  })
}))
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  Notification: class {},
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: {}
}))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  ensureAutowinAppData: () => 'donnees'
}))
vi.mock('../conversations/bascule-dossier-conversation', async (importer) => ({
  ...(await importer<typeof import('../conversations/bascule-dossier-conversation')>()),
  revenirSiSaCopieADisparu: (_fil: unknown, revenir: () => void) => {
    d.journal.push('retour de la copie disparue')
    revenir()
    return true
  },
  refuserTourSiDossierDisparu: () => {
    d.journal.push('refus du dossier disparu')
    if (d.refuse) throw new Error('dossier disparu')
  }
}))
vi.mock('../chat/chat-turn-publication', async (importer) => ({
  ...(await importer<typeof import('../chat/chat-turn-publication')>()),
  photographierDebutDeTour: async (dossier: string) => {
    d.journal.push('photo de publication')
    d.photographies.push(dossier)
    return { repo: dossier, dirty: new Map() }
  }
}))
vi.mock('../git/photo-du-code', async (importer) => ({
  ...(await importer<typeof import('../git/photo-du-code')>()),
  photographierLeCode: async () => void d.journal.push('photo du code')
}))
vi.mock('../activity/gestes-en-direct', async (importer) => ({
  ...(await importer<typeof import('../activity/gestes-en-direct')>()),
  suivreLesGestes: () => {
    d.journal.push('suivi des gestes')
    return { commandes: () => [], ecritsParUnAutre: vi.fn(), fermer: d.gestesFermes }
  }
}))
vi.mock('../copies/copie-a-la-demande-app', async (importer) => {
  const vrai = await importer<typeof import('../copies/copie-a-la-demande-app')>()
  return {
    ...vrai,
    inscrireCopieALaDemande: (
      fil: string,
      entree: Parameters<typeof vrai.inscrireCopieALaDemande>[1]
    ) => {
      d.journal.push('copie à la demande inscrite')
      d.inscrite = entree.ouvrir
      return vrai.inscrireCopieALaDemande(fil, entree)
    }
  }
})
vi.mock('../copies/copie-de-tache', async (importer) => ({
  ...(await importer<typeof import('../copies/copie-de-tache')>()),
  engagerLEnvoi: () => vi.fn()
}))
vi.mock('../runs/run-autoclose', async (importer) => ({
  ...(await importer<typeof import('../runs/run-autoclose')>()),
  defaultGitRunner: async () => async () => ''
}))
vi.mock('../git/git-apres-fil', async (importer) => ({
  ...(await importer<typeof import('../git/git-apres-fil')>()),
  lireAmont: async () => 'amont',
  commitsPublies: d.commitsPublies,
  autorisationDuFil: () => ({
    demande: 'Corrige',
    demandesDuFil: [],
    ...(d.interdit ? { refus: 'envoi interdit' } : {})
  })
}))
vi.mock('../chat/controle-lot-direct', async (importer) => ({
  ...(await importer<typeof import('../chat/controle-lot-direct')>()),
  controlerRetourDuLot: d.controlerLeLot
}))
vi.mock('../commands/jugement-plan', async (importer) => ({
  ...(await importer<typeof import('../commands/jugement-plan')>()),
  jugementDuTour: () => (d.lot ? 'lot' : undefined)
}))
vi.mock('../chat/relecture-gros-tour', () => ({ relireLeGrosTour: async () => false }))
vi.mock('../chat/rendement-fin-de-tache', () => ({ rendementEnFinDeTache: async () => undefined }))

interface Montage {
  auto?: boolean
  passage?: 'rien' | 'a-la-demande'
  repris?: boolean
  /** « Reprendre les fils coupés par le quota » : éteint dans une instance de test. */
  repriseDesFils?: boolean
  resultat?: { ok: boolean; cancelled?: boolean }
  /** Joué pendant que le modèle répond. */
  pendant?: () => unknown
  ranger?: (finDuTour: Promise<unknown>) => Promise<void>
  publication?: Promise<unknown>
}

function monter(m: Montage = {}) {
  const note = (etape: string) => (): void => void d.journal.push(etape)
  const publishChatTurn = vi.fn(async (demande: unknown) => {
    void demande
    return m.publication
  })
  const ajouter = vi.fn()
  const finDePublication = vi.fn()
  const debut = vi.fn((...entree: unknown[]) => {
    void entree
    return finDePublication
  })
  const verifierAvantPublication = vi.fn()
  const suivre = vi.fn((_fil: string, faire: () => unknown) => faire())
  const surFinDeTour = vi.fn()
  const replanifier = vi.fn()
  const deps = {
    lancerTour: vi.fn(async () => {
      d.journal.push('réponse du modèle')
      await m.pendant?.()
      return { ok: true, turnId: 'tour-1', text: 'Fait', ...m.resultat }
    }),
    avisAvantTour: { retenir: vi.fn(), liberer: vi.fn(), annoncer: vi.fn() },
    alignerDossierSurLaDemande: note('bascule par chemin cité'),
    avertirDossierSansEffet: vi.fn(),
    passerLeFilDansSaCopie: vi.fn(async () => {
      // Une vraie ouverture prend du temps : sans `await`, la suite passerait devant.
      await new Promise((suite) => setTimeout(suite, 5))
      d.journal.push('passage dans la copie')
      return m.passage ?? 'rien'
    }),
    rangerSurLePremierMessage: vi.fn(
      async (_fil: string, _messages: unknown, fin: Promise<void>) => {
        d.journal.push('rangement')
        await m.ranger?.(fin)
      }
    ),
    ouvrirLaCopieEnPleinTour: async () => ({ ok: true, chemin: 'la-copie' }),
    noterLaCopieDejaOuverte: async () => {},
    notifierFinDeTour: vi.fn(),
    suiviGitApresFil: { file: { ajouter } },
    suiviDesPlans: { coordinateur: { surFinDeTour, planDuFil: () => undefined } },
    suiviDesFilsCoupes: { reprise: { replanifier } },
    mesureDesEcarts: { planifier: vi.fn() },
    boardDuPoste: { recopierLeBoard: vi.fn() },
    reparationDuRefus: {},
    planifierLeMenageDesCopies: vi.fn(note('ménage replanifié'))
  }
  const os = {
    autoCloseEnabled: () => m.auto ?? true,
    gitApresFilActif: () => true,
    tourLaisseDuTravail: async () => true,
    publishChatTurn,
    executionSupervisor: { runOutsideCurrent: (f: () => unknown) => f() },
    conversations: {
      get: () => ({ messages: [], projectPath: 'depot' }),
      append: vi.fn(note('bloc git posé')),
      revenirDeLaCopie: vi.fn()
    }
  }
  const { tourCompteDesReception, runPilotChat, observateurDesPlans } = creerLeTourDuChat(
    {
      os,
      bus: { verifierAvantPublication },
      repriseDesFilsActive: m.repriseDesFils ?? true,
      agentModelsReady: Promise.resolve(),
      agentModels: [],
      dossierDuTour: () => 'depot',
      activeChatTurns: {
        trackPreparation: suivre,
        inFlightConversations: () => [],
        isInFlight: () => false,
        departs: { active: false }
      },
      journalDesBesoins: { noterTour: async () => null },
      mascotteDuBureau: { finDeTour: vi.fn() },
      publicationsEnVol: { debut },
      broadcast: vi.fn()
    } as never,
    deps as never
  )
  const jouer = (): ReturnType<typeof tourCompteDesReception> =>
    tourCompteDesReception(
      undefined,
      [{ role: 'user', content: 'Corrige' }],
      'fil',
      undefined,
      m.repris ? ({} as never) : undefined
    )
  return {
    jouer,
    deps,
    os,
    publishChatTurn,
    debut,
    finDePublication,
    ajouter,
    verifierAvantPublication,
    suivre,
    surFinDeTour,
    replanifier,
    runPilotChat,
    observateurDesPlans
  }
}

/** Les étapes nommées, dans l'ordre où elles ont eu lieu. */
const parmi = (...etapes: string[]): string[] => d.journal.filter((e) => etapes.includes(e))

beforeEach(() => {
  d.journal = []
  d.photographies = []
  d.inscrite = undefined
  d.refuse = false
  d.interdit = false
  d.lot = false
  d.controlerLeLot.mockClear()
  d.gestesFermes.mockClear()
  d.commitsPublies.mockReset().mockResolvedValue([])
})
afterEach(() => vi.restoreAllMocks())

describe('le début du tour', () => {
  it('la bascule par chemin cité prime, puis la copie, puis tout ce qui lit le dossier', async () => {
    await monter().jouer()
    const attendu = [
      'bascule par chemin cité',
      'passage dans la copie',
      'photo de publication',
      'photo du code',
      'réponse du modèle'
    ]
    expect(parmi(...attendu)).toEqual(attendu)
  })

  it('une copie disparue ramène le fil chez lui AVANT le refus du dossier disparu', async () => {
    const { jouer, os } = monter()
    await jouer()
    expect(d.journal.slice(0, 2)).toEqual([
      'retour de la copie disparue',
      'refus du dossier disparu'
    ])
    expect(os.conversations.revenirDeLaCopie).toHaveBeenCalledWith('fil')
  })

  it('un dossier disparu refuse le tour : le modèle n’est pas appelé', async () => {
    d.refuse = true
    const { jouer, deps } = monter()
    await expect(jouer()).rejects.toThrow('dossier disparu')
    expect(deps.lancerTour).not.toHaveBeenCalled()
  })

  it('un tour repris après un redémarrage ne change pas de dossier et n’est pas rephotographié', async () => {
    const { jouer, deps } = monter({ repris: true })
    await jouer()
    expect(deps.passerLeFilDansSaCopie).not.toHaveBeenCalled()
    expect(parmi('retour de la copie disparue', 'photo du code')).toEqual([])
    expect(deps.lancerTour).toHaveBeenCalledOnce()
  })

  it('sans publication automatique, l’arbre n’est pas photographié et rien ne part', async () => {
    const { jouer, publishChatTurn } = monter({ auto: false })
    await jouer()
    expect(d.photographies).toEqual([])
    expect(publishChatTurn).not.toHaveBeenCalled()
  })
})

describe('le rangement au premier message', () => {
  it('part après la bascule, sans retenir la réponse, et apprend la vraie fin du tour', async () => {
    let fini = false
    let finiPendantLaReponse: boolean | undefined
    const { jouer } = monter({
      ranger: async (fin) => {
        await fin
        fini = true
      },
      pendant: async () => {
        await new Promise((suite) => setTimeout(suite, 5))
        finiPendantLaReponse = fini
      }
    })
    // Un rangement attendu bloquerait ici pour toujours : il attend lui-même la fin du tour.
    await jouer()
    expect(parmi('bascule par chemin cité', 'rangement', 'réponse du modèle')).toEqual([
      'bascule par chemin cité',
      'rangement',
      'réponse du modèle'
    ])
    expect(finiPendantLaReponse).toBe(false)
    await vi.waitFor(() => expect(fini).toBe(true))
  })

  it('apprend la fin d’un tour qui échoue', async () => {
    let fini = false
    const { jouer } = monter({
      ranger: (fin) => fin.then(() => void (fini = true)),
      pendant: () => Promise.reject(new Error('modèle injoignable'))
    })
    await expect(jouer()).rejects.toThrow('modèle injoignable')
    await vi.waitFor(() => expect(fini).toBe(true))
  })

  it('un rangement en échec ne touche pas la réponse', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { jouer } = monter({ ranger: () => Promise.reject(new Error('petit modèle en panne')) })
    await expect(jouer()).resolves.toMatchObject({ ok: true })
  })
})

describe('la copie à la première écriture', () => {
  it('s’inscrit après le suivi des gestes et la photo, avant la réponse, et se retire à la fin', async () => {
    let pendant: boolean | undefined
    const { jouer } = monter({
      passage: 'a-la-demande',
      pendant: () => void (pendant = copieALaDemandeInscrite('fil'))
    })
    await jouer()
    const attendu = [
      'suivi des gestes',
      'photo de publication',
      'copie à la demande inscrite',
      'réponse du modèle'
    ]
    expect(parmi(...attendu)).toEqual(attendu)
    expect(pendant).toBe(true)
    expect(copieALaDemandeInscrite('fil')).toBe(false)
    await vi.waitFor(() => expect(d.gestesFermes).toHaveBeenCalledOnce())
  })

  it('se retire et ferme ses gestes même quand le tour échoue', async () => {
    const { jouer } = monter({
      passage: 'a-la-demande',
      pendant: () => Promise.reject(new Error('coupé'))
    })
    await expect(jouer()).rejects.toThrow('coupé')
    expect(copieALaDemandeInscrite('fil')).toBe(false)
    await vi.waitFor(() => expect(d.gestesFermes).toHaveBeenCalledOnce())
  })

  it('ouverte pendant le tour, c’est elle que l’envoi publie', async () => {
    const { jouer, publishChatTurn } = monter({
      passage: 'a-la-demande',
      pendant: () => d.inscrite?.()
    })
    await jouer()
    expect(d.photographies).toEqual(['depot', 'la-copie'])
    expect(publishChatTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ debut: expect.objectContaining({ repo: 'la-copie' }) })
    )
  })
})

describe('la fin du tour', () => {
  it('publie le tour réussi sans faire attendre la réponse', async () => {
    const { jouer, publishChatTurn } = monter({ publication: new Promise(() => undefined) })
    await expect(jouer()).resolves.toMatchObject({ ok: true })
    expect(publishChatTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ conversationId: 'fil', turnId: 'tour-1' })
    )
  })

  it.each([{ ok: false }, { ok: true, cancelled: true }])(
    'ne publie rien d’un tour en échec ou arrêté (%o)',
    async (resultat) => {
      const { jouer, publishChatTurn } = monter({ resultat })
      await jouer()
      expect(publishChatTurn).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['réussie', () => undefined],
    ['en échec', () => Promise.reject(new Error('git en panne'))]
  ])(
    'une publication %s est comptée jusqu’à sa fin : un redémarrage l’attend',
    async (_c, issue) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const partie = promesseOuverte<void>()
      const { jouer, debut, finDePublication } = monter({ publication: partie.promise.then(issue) })
      await jouer()
      expect(debut).toHaveBeenCalledOnce()
      const [fil, travail] = debut.mock.calls[0]!
      expect(fil).toBe('fil')
      // Sans ce constat, l'écran ne saurait pas qu'un travail entre dans son projet.
      await expect(travail).resolves.toBe(true)
      expect(finDePublication).not.toHaveBeenCalled()
      partie.resolve()
      await vi.waitFor(() => expect(finDePublication).toHaveBeenCalledOnce())
    }
  )

  it('fait contrôler ce qui part au nom de son fil', async () => {
    const { jouer, publishChatTurn, verifierAvantPublication } = monter()
    await jouer()
    const demande = publishChatTurn.mock.calls[0]![0] as {
      verifierAvantPublication: (repo: string, fichiers: string[]) => unknown
    }
    demande.verifierAvantPublication('depot', ['a.ts'])
    expect(verifierAvantPublication).toHaveBeenCalledExactlyOnceWith('depot', ['a.ts'], ['fil'])
  })

  it('fait contrôler le retour d’un lot au nom de son fil, et rien d’autre', async () => {
    await monter().jouer()
    expect(d.controlerLeLot).not.toHaveBeenCalled()
    d.lot = true
    const { jouer, verifierAvantPublication } = monter()
    await jouer()
    expect(d.controlerLeLot).toHaveBeenCalledOnce()
    const verifier = d.controlerLeLot.mock.calls[0]![2] as (chemins: string[]) => unknown
    verifier(['a.ts'])
    expect(verifierAvantPublication).toHaveBeenCalledExactlyOnceWith('depot', ['a.ts'], ['fil'])
  })

  const COMMITE = { project: { status: 'committed' } }
  it('un commit resté sur main local passe à la file des envois', async () => {
    const { jouer, ajouter } = monter({ publication: Promise.resolve(COMMITE) })
    await jouer()
    await vi.waitFor(() =>
      expect(ajouter).toHaveBeenCalledExactlyOnceWith('fil', [], 'fil', { commitsLocaux: true })
    )
  })

  it('une interdiction écrite pendant la publication retient aussi cette file', async () => {
    const publication = promesseOuverte<unknown>()
    const { jouer, ajouter, deps } = monter({ publication: publication.promise })
    await jouer()
    d.interdit = true
    publication.resolve(COMMITE)
    await vi.waitFor(() => expect(deps.planifierLeMenageDesCopies).toHaveBeenCalled())
    expect(ajouter).not.toHaveBeenCalled()
  })

  it('replanifie le ménage des copies une fois le bloc git posé', async () => {
    d.commitsPublies.mockResolvedValue([{ sha: 'a'.repeat(40), sujet: 'fix: a' }])
    const { jouer } = monter()
    await jouer()
    await vi.waitFor(() => expect(parmi('ménage replanifié')).toHaveLength(1))
    expect(parmi('bloc git posé', 'ménage replanifié')).toEqual([
      'bloc git posé',
      'ménage replanifié'
    ])
  })
})

describe('le tour compté et annoncé', () => {
  it('compte dès sa réception, et s’annonce au plan une fois décompté', async () => {
    const { runPilotChat, suivre, surFinDeTour } = monter()
    suivre.mockImplementation(async (_fil, faire) => {
      d.journal.push('compté')
      try {
        return await faire()
      } finally {
        d.journal.push('décompté')
      }
    })
    surFinDeTour.mockImplementation(() => void d.journal.push('annoncé'))
    await runPilotChat(undefined, [{ role: 'user', content: 'Corrige' }], 'fil')
    await vi.waitFor(() => expect(surFinDeTour).toHaveBeenCalledOnce())
    expect(suivre).toHaveBeenCalledExactlyOnceWith('fil', expect.any(Function))
    expect(d.journal[0]).toBe('compté')
    expect(parmi('décompté', 'annoncé')).toEqual(['décompté', 'annoncé'])
  })

  it.each([
    ['un tour en échec relit les fils coupés par le quota', false, true, 1],
    ['un tour réussi ne les relit pas', true, true, 0],
    ['une instance de test ne les relit jamais', false, false, 0]
  ])('%s', (_cas, ok, repriseDesFils, fois) => {
    const { observateurDesPlans, replanifier } = monter({ repriseDesFils })
    observateurDesPlans('fil', { ok })
    expect(replanifier).toHaveBeenCalledTimes(fois)
  })
})
