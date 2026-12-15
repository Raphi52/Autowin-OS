import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { reprisesDePublication } from '../verify/controles-de-publication'
import type { publierLaCopieQuitteeDuFil, publierTourDeChat } from '../chat/chat-turn-publication'
import { creerLeTourDuChat } from './chat-tour'
import { AutowinOS } from '../app/os'
import { composerPromptDeReparation } from '../chat/reparation-du-refus'

const doubles = vi.hoisted(() => ({
  git: vi.fn(async (args: string[]) => (args.includes('--show-toplevel') ? process.cwd() : '')),
  saisies: vi.fn((): { texte: string; origine?: string }[] => []),
  direct: vi.fn<typeof publierTourDeChat>(),
  envoi: vi.fn(async () => ({ status: 'pushed', files: 1, branch: 'main', mode: 'direct' })),
  quittee: vi.fn<typeof publierLaCopieQuitteeDuFil>(async () => undefined)
}))
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  Notification: class {},
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: {}
}))
vi.mock('../store/journal-saisie', async (importer) => ({
  ...(await importer<typeof import('../store/journal-saisie')>()),
  lireSaisies: doubles.saisies
}))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  ensureAutowinAppData: () => process.cwd()
}))
vi.mock('../runs/run-autoclose', async (importer) => ({
  ...(await importer<typeof import('../runs/run-autoclose')>()),
  defaultGitRunner: async () => doubles.git,
  autoCloseRun: doubles.envoi
}))
vi.mock('../activity/conversation-file-trace-spool', async (importer) => ({
  ...(await importer<typeof import('../activity/conversation-file-trace-spool')>()),
  readRecentConversationFileTraces: async () => []
}))
vi.mock('../git/photo-du-code', async (importer) => ({
  ...(await importer<typeof import('../git/photo-du-code')>()),
  photographierLeCode: vi.fn()
}))
vi.mock('../chat/chat-turn-publication', async (importer) => ({
  ...(await importer<typeof import('../chat/chat-turn-publication')>()),
  publierTourDeChat: doubles.direct,
  publierLaCopieQuitteeDuFil: doubles.quittee
}))

async function fin(
  options: {
    demande?: string
    avant?: string
    chef?: string
    fond?: boolean
    reprise?: boolean
    auto?: boolean
    apres?: boolean
    pendant?: () => void
    envoyerTour?: () => Promise<{ ok?: boolean }>
  } = {}
) {
  const demande = options.demande ?? 'Corrige la facture'
  const messages = [options.avant, demande]
    .filter(Boolean)
    .map((content) => ({ role: 'user', content }))
  const append = vi.fn()
  const plan = options.chef
    ? {
        role: 'enfant',
        rang: 1,
        plan: {
          chef: 'chef',
          lots: [{ fil: 'fil', rang: 1, etat: 'en-cours' }],
          statut: 'en-cours'
        }
      }
    : undefined
  const coordinateur = { planDuFil: (id: string) => (id === 'fil' ? plan : undefined) }
  const os = Object.assign(Object.create(AutowinOS.prototype), {
    autoClose: options.auto ?? true,
    gitApresFil: options.apres ?? true,
    worktrees: {},
    chatTurnPublications: Promise.resolve(),
    conversations: {
      get: (id: string) =>
        id === 'chef'
          ? { messages: [{ role: 'user', content: options.chef }] }
          : { messages, copieDuFil: { chemin: 'copie', depot: process.cwd() } },
      append
    }
  })
  const publier = vi.spyOn(os, 'publishChatTurn')
  const ajouter = vi.fn()
  const ctx = {
    os,
    bus: { plansDeLots: coordinateur },
    dossierDuTour: () => process.cwd(),
    activeChatTurns: {
      trackPreparation: (_: string, f: () => unknown) => f(),
      inFlightConversations: () => [],
      isInFlight: () => false
    },
    journalDesBesoins: { noterTour: async () => null },
    mascotteDuBureau: { finDeTour: vi.fn() },
    publicationsEnVol: { debut: () => vi.fn() },
    broadcast: vi.fn()
  }
  const deps = {
    lancerTour: async () => {
      options.pendant?.()
      return { ok: true, turnId: 'tour', text: 'Publie tout' }
    },
    avisAvantTour: { retenir: vi.fn(), liberer: vi.fn() },
    alignerDossierSurLaDemande: vi.fn(),
    avertirDossierSansEffet: vi.fn(),
    passerLeFilDansSaCopie: async () => 'rien',
    rangerSurLePremierMessage: async () => {},
    notifierFinDeTour: vi.fn(),
    suiviGitApresFil: { file: { ajouter } },
    suiviDesPlans: { coordinateur },
    reparationDuRefus: { envoyerTour: options.envoyerTour },
    planifierLeMenageDesCopies: vi.fn()
  }
  const { tourCompteDesReception } = creerLeTourDuChat(ctx as never, deps as never)
  const retour = await tourCompteDesReception(
    undefined,
    [{ role: 'user', content: demande }],
    'fil',
    {} as never,
    options.reprise ? ({} as never) : undefined,
    { background: options.fond, readOnly: false, maxIterations: 1 }
  )
  await os.chatTurnPublications
  return { publier, ajouter, retour, append, os }
}

describe('fin de tour réelle, Git simulé', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    doubles.direct.mockReset().mockResolvedValue(undefined)
    doubles.saisies.mockReturnValue([])
  })
  afterEach(() => reprisesDePublication.annuler('fil'))
  it.each([
    { demande: 'Corrige sans commit ni push' },
    { avant: 'Ne publie rien', demande: 'continue', reprise: true },
    { fond: true },
    { auto: false },
    { apres: false },
    { demande: '« Publie tout »' },
    { demande: '« Publie tout ».' },
    { demande: '`git push`' },
    { demande: 'Corrige sans faire de commit ni de push' },
    { demande: 'Corrige sans aucun commit ni push' },
    { demande: 'Ne fais ni commit ni push' },
    { demande: 'Corrige sans faire un commit' },
    { demande: "Publie (Mode auto — dernière demande de l'utilisateur : « Corrige ». Suite)" },
    { chef: 'Sans commit ni push', demande: 'Publie le lot' },
    { chef: '/git', demande: 'Publie le lot' },
    { demande: '/git termine' }
  ])('aucun départ, même vers la copie quittée pour %j', async (options) => {
    const { publier, ajouter, retour, append } = await fin(options)
    expect(publier).not.toHaveBeenCalled()
    expect(doubles.direct).not.toHaveBeenCalled()
    expect(doubles.quittee).not.toHaveBeenCalled()
    expect(ajouter).not.toHaveBeenCalled()
    if ('chef' in options)
      expect(retour.echecOrchestration).toMatch(
        options.chef === '/git' ? /second envoi/i : /interdit/i
      )
    expect(append).toHaveBeenCalledWith(
      'fil',
      expect.objectContaining({ content: expect.stringContaining('Le travail reste en local') })
    )
  })
  it('une suggestion automatique seule ne peut pas autoriser la publication', async () => {
    doubles.saisies.mockReturnValue([{ texte: 'Publie', origine: 'mode-auto' }])
    const { publier } = await fin({ demande: 'Publie' })
    expect(publier).not.toHaveBeenCalled()
  })
  it('un seul départ sous accord configuré, y compris si le texte cite un exemple', async () => {
    const { publier, ajouter } = await fin({ demande: 'Teste le cas « sans commit ni push »' })
    expect(publier).toHaveBeenCalledTimes(1)
    expect(doubles.direct).toHaveBeenCalledTimes(1)
    expect(doubles.quittee).toHaveBeenCalledTimes(1)
    expect(doubles.direct).toHaveBeenCalledBefore(doubles.quittee)
    expect(doubles.quittee).toHaveBeenCalledWith(
      expect.objectContaining({
        copie: 'copie',
        porte: expect.objectContaining({ depot: process.cwd() })
      })
    )
    expect(doubles.quittee.mock.calls[0]?.[0]).toHaveProperty(
      'porte',
      doubles.direct.mock.calls[0]?.[0].porte
    )
    expect(ajouter).not.toHaveBeenCalled()
  })
  it('la suggestion auto ne remplace jamais une interdiction humaine sortie de l’historique', async () => {
    doubles.saisies.mockReturnValue([
      { texte: 'Sans commit ni push' },
      { texte: 'Publie', origine: 'mode-auto' }
    ])
    const { publier } = await fin({ demande: 'Publie' })
    expect(publier).not.toHaveBeenCalled()
  })
  it('relit un refus arrivé en cours de tour', async () => {
    const { publier } = await fin({
      pendant: () => doubles.saisies.mockReturnValue([{ texte: 'Ne pousse rien' }])
    })
    expect(publier).not.toHaveBeenCalled()
  })

  it('un texte du mode auto ne devient pas la demande humaine', async () => {
    doubles.saisies.mockReturnValue([
      { texte: 'Corrige' },
      { texte: '/git publie', origine: 'mode-auto' }
    ])
    const { publier } = await fin({ demande: '/git publie', avant: 'Corrige' })
    expect(publier).toHaveBeenCalledWith(expect.objectContaining({ request: 'Corrige' }))
  })
  /*
   * L'APP S'INTERDISAIT SA PROPRE PUBLICATION (2026-12-15, conv-2589). Son message de réparation dit au
   * modèle « Ne commite pas et ne pousse pas » ; lu comme une demande de l'utilisateur, il bloquait le
   * fil pour toujours. 5 réparations sur 5 concernées (conv-2544, 2587, 2589, 2590, 2594).
   */
  describe('le tour de réparation écrit par Autowin', () => {
    const reparation = composerPromptDeReparation(
      'Modifié et non commité dans le dossier partagé : src/a.ts. Autowin retentera tout seul.'
    )
    const porteRefusee = {
      runId: 'fil',
      branch: 'main',
      at: '2026-12-15',
      project: { status: 'skipped' as const, reason: 'porte-refusee' as const, detail: 'conflit' }
    }
    it('publie : sa consigne au modèle n’est pas une interdiction de l’utilisateur', async () => {
      const { publier } = await fin({ avant: 'Corrige la facture', demande: reparation })
      expect(publier).toHaveBeenCalledWith(
        expect.objectContaining({ request: 'Corrige la facture' })
      )
    })
    it('un tour suivant de l’utilisateur publie aussi, la réparation restée dans le fil', async () => {
      const { publier } = await fin({ avant: reparation, demande: 'Corrige le total' })
      expect(publier).toHaveBeenCalledTimes(1)
    })
    it('ne lève jamais une interdiction posée par l’utilisateur', async () => {
      const { publier, append } = await fin({ avant: 'Ne publie rien', demande: reparation })
      expect(publier).not.toHaveBeenCalled()
      expect(append).toHaveBeenCalledWith(
        'fil',
        expect.objectContaining({ content: expect.stringContaining('« Ne publie rien »') })
      )
    })
    it('refusé à son tour, ne lance pas une seconde réparation', async () => {
      doubles.direct.mockResolvedValue(porteRefusee as never)
      const envoyerTour = vi.fn(async () => ({ ok: true }))
      await fin({ avant: 'Corrige la facture', demande: reparation, envoyerTour })
      expect(envoyerTour).not.toHaveBeenCalled()
      await fin({ demande: 'Corrige la facture', envoyerTour })
      expect(envoyerTour).toHaveBeenCalledTimes(1)
    })
  })
  it('un refus renouvelé entre les deux passages interdit la copie quittée et le rattrapage du lot', async () => {
    doubles.direct.mockImplementationOnce(async () => {
      doubles.saisies.mockReturnValue([{ texte: 'Sans commit ni push' }])
      return undefined
    })
    const { retour, ajouter } = await fin({ chef: 'Corrige les fichiers' })
    expect(doubles.direct).toHaveBeenCalledOnce()
    expect(doubles.quittee).not.toHaveBeenCalled()
    expect(ajouter).not.toHaveBeenCalled()
    expect(retour.echecOrchestration).toMatch(/interdite/i)
  })
  it('le refus de la seule copie quittée parvient au lot, sans fausse réussite', async () => {
    doubles.quittee.mockResolvedValueOnce({
      runId: 'fil',
      branch: 'main',
      at: '2026-12-15',
      project: { status: 'skipped', reason: 'controle-indisponible', detail: 'Tests absents' }
    })
    const { retour, ajouter, append } = await fin({ chef: 'Corrige' })
    expect(append).toHaveBeenCalledWith(
      'fil',
      expect.objectContaining({ content: expect.stringContaining('Tests absents') })
    )
    expect(retour.echecOrchestration).toBe('Tests absents')
    expect(ajouter).not.toHaveBeenCalled()
  })

  it.each(['disponible', 'refus', 'désactivé', 'modifié', 'encore absent'] as const)(
    'copie de vérification indisponible puis %s, une seule reprise du même travail',
    async (cas) => {
      const { publierTourDeChat: executer, verifierCeQuiPart } = await vi.importActual<
        typeof import('../chat/chat-turn-publication')
      >('../chat/chat-turn-publication')
      const repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'preuve-tour-')))
      const relatif = 'src/main/mine.ts'
      mkdirSync(join(repo, 'src', 'main'), { recursive: true })
      const fichier = join(repo, relatif)
      const chemin = join(repo, 'controle')
      mkdirSync(chemin)
      writeFileSync(fichier, 'version 1')
      const ouvrirCopie = vi.fn(async () => {
        if (ouvrirCopie.mock.calls.length === 1 || cas === 'encore absent')
          throw new Error('copie occupée')
        return { chemin, fermer: async () => {} }
      })
      const verifier = vi.fn(async () => ({
        statut: 'vert' as const,
        commande: 'vitest',
        testsJoues: 1
      }))
      const typer = vi.fn(async () => ({ statut: 'vert' as const, projets: ['node' as const] }))
      doubles.direct.mockImplementation((input) =>
        executer({
          ...input,
          debut: { ...input.debut, repo },
          porte: undefined,
          langueDuCompteRendu: 'fr',
          runGit: async (args) => (args[0] === 'status' ? '?? ' + relatif + '\0' : 'base'),
          traces: [
            {
              conversationId: 'fil',
              turnId: 'tour',
              timestamp: new Date().toISOString(),
              source: 'chat_tool',
              workspaceRoot: repo,
              paths: [relatif]
            }
          ],
          ouvrirCopie,
          typerAvantPublication: typer,
          verifierAvantPublication: verifier
        })
      )
      try {
        const { os, ajouter, append } = await fin()
        expect(os.lastAutoClose?.project).toMatchObject({
          status: 'skipped',
          reason: 'controle-indisponible'
        })
        expect(append).toHaveBeenCalledWith(
          'fil',
          expect.objectContaining({ content: expect.stringContaining('copie occupée') })
        )
        expect(doubles.envoi).not.toHaveBeenCalled()
        expect(ajouter).not.toHaveBeenCalled()
        reprisesDePublication.disponible(repo, 'tests')
        reprisesDePublication.disponible(chemin, 'copie')
        expect(doubles.direct).toHaveBeenCalledTimes(1)
        if (cas === 'refus') doubles.saisies.mockReturnValue([{ texte: 'Sans commit ni push' }])
        if (cas === 'modifié') writeFileSync(fichier, 'version 2')
        if (cas === 'désactivé') os.gitApresFil = false
        // Une autre vérification vient réellement d'obtenir sa copie dans ce dépôt.
        await verifierCeQuiPart(
          repo,
          [relatif],
          async () => ({ statut: 'vert', commande: 'vitest', testsJoues: 1 }),
          async () => ({ chemin, fermer: async () => {} })
        )
        reprisesDePublication.disponible(repo, 'copie')
        await os.chatTurnPublications
        reprisesDePublication.disponible(repo, 'copie')
        expect(doubles.direct).toHaveBeenCalledTimes(['refus', 'désactivé'].includes(cas) ? 1 : 2)
        expect(typer).toHaveBeenCalledTimes(['disponible', 'encore absent'].includes(cas) ? 2 : 1)
        expect(verifier).toHaveBeenCalledTimes(cas === 'disponible' ? 1 : 0)
        expect(doubles.envoi).toHaveBeenCalledTimes(cas === 'disponible' ? 1 : 0)
        expect(readFileSync(fichier, 'utf8')).toBe(cas === 'modifié' ? 'version 2' : 'version 1')
      } finally {
        supprimerArbre(repo)
      }
    }
  )
})
