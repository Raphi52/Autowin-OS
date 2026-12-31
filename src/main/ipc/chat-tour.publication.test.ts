import {
  afterAll,
  beforeAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi
} from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import type { AutoCloseReport } from '../runs/run-autoclose'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileParCle } from '../git/file-par-projet'
import { creerPlan, lirePlanDeLots, promptDeReveil, promptDuLot } from '../../shared/plan-de-lots'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { reprisesDePublication } from '../verify/controles-de-publication'
import type { publierLaCopieQuitteeDuFil, publierTourDeChat } from '../chat/chat-turn-publication'
import type { lireLesCommitsDuLot } from '../chat/commits-du-lot'
import type { relireLeGrosTour } from '../chat/relecture-gros-tour'
import type { rendementEnFinDeTache } from '../chat/rendement-fin-de-tache'
import { creerLeTourDuChat } from './chat-tour'
import { noterGesteEnDirect } from '../activity/gestes-en-direct'
import { AutowinOS } from '../app/os'
import { SUITE_NOUVEL_ESSAI } from '../../shared/echec-publication'
import { REPARATIONS_MAX, composerPromptDeReparation } from '../chat/reparation-du-refus'
import { promptDOrdre } from '../conversations/messages-entre-fils-app'

const doubles = vi.hoisted(() => ({
  /** Données de l'app : hors du dépôt, où les contrôles laisseraient leur journal. */
  donnees: '',
  /** Fichiers que le tour laisse non commités : sans eux, il n'y a rien à refuser. */
  laisses: ['src/facture.ts'],
  git: vi.fn(async (args: string[]): Promise<string> => {
    if (args.includes('--show-toplevel')) return process.cwd()
    return args[0] === 'status' ? doubles.laisses.map((f) => ` M ${f}\0`).join('') : ''
  }),
  saisies: vi.fn((): { texte: string; origine?: string }[] => []),
  direct: vi.fn<typeof publierTourDeChat>(),
  envoi: vi.fn(async () => ({ status: 'pushed', files: 1, branch: 'main', mode: 'direct' })),
  relecture: vi.fn<typeof relireLeGrosTour>(async () => false),
  quittee: vi.fn<typeof publierLaCopieQuitteeDuFil>(async () => undefined),
  commits: vi.fn<typeof lireLesCommitsDuLot>(),
  rendement: vi.fn<typeof rendementEnFinDeTache>(async () => undefined)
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
  ensureAutowinAppData: () => doubles.donnees
}))
vi.mock('../runs/run-autoclose', async (importer) => ({
  ...(await importer<typeof import('../runs/run-autoclose')>()),
  defaultGitRunner: async () => doubles.git,
  autoCloseRun: doubles.envoi
}))
vi.mock('../activity/conversation-file-trace-spool', async (importer) => ({
  ...(await importer<typeof import('../activity/conversation-file-trace-spool')>()),
  readRecentConversationFileTraces: async () => [
    {
      conversationId: 'fil',
      turnId: 'tour',
      timestamp: new Date().toISOString(),
      source: 'chat_tool',
      workspaceRoot: process.cwd(),
      paths: ['src/facture.ts', 'src/interface.ts']
    }
  ]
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
vi.mock('../chat/commits-du-lot', () => ({ lireLesCommitsDuLot: doubles.commits }))
vi.mock('../chat/relecture-gros-tour', async (importer) => ({
  ...(await importer<typeof import('../chat/relecture-gros-tour')>()),
  relireLeGrosTour: doubles.relecture
}))
vi.mock('../chat/rendement-fin-de-tache', () => ({ rendementEnFinDeTache: doubles.rendement }))

const gitParDefaut = doubles.git.getMockImplementation()!

async function fin(
  options: {
    demande?: string
    avant?: string
    /** Un avis d'envoi de l'app, posé dans le fil avant ce tour. */
    avis?: string
    chef?: string
    fond?: boolean
    reprise?: boolean
    depuisLeChat?: boolean
    auto?: boolean
    partage?: boolean
    enCoulisses?: true
    /** Copie ouverte pendant le tour sans passer par l'app : rien ne la note sur le fil. */
    copieAPart?: string
    apres?: boolean
    pendant?: () => void
    envoyerTour?: (fil: string, texte: string) => Promise<undefined>
    /** Le tour finit autrement que par une réponse. */
    issue?: { ok: false; cancelled?: boolean; error?: string }
    /** La réponse du tour et celle du chef, finies et rangées comme `beginTurn` le fait. */
    dit?: string
    chefDit?: string
  } = {}
) {
  const demande = options.demande ?? 'Corrige la facture'
  const reponse = (question: string, texte?: string): object[] =>
    texte === undefined
      ? []
      : [
          {
            role: 'assistant',
            parentMessageId: question,
            turnId: `tour-${question}`,
            status: 'completed',
            content: texte,
            parts: [{ kind: 'text', text: texte }],
            runtime: { provider: 'claude', ouvertDepuisLeChat: true }
          }
        ]
  const messages = [
    ...(options.avant ? [{ role: 'user', content: options.avant }] : []),
    ...(options.avis ? [{ role: 'assistant', content: options.avis }] : []),
    { role: 'user', content: demande, messageId: 'question' },
    // beginTurn porte la provenance du tour sur la réponse, même quand son texte est encore vide.
    ...(options.depuisLeChat === undefined
      ? []
      : [
          {
            role: 'assistant',
            parentMessageId: 'question',
            content: 'Publie tout',
            runtime: {
              provider: 'codex',
              ...(options.depuisLeChat ? { ouvertDepuisLeChat: true } : {})
            }
          }
        ]),
    ...reponse('question', options.dit)
  ]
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
  const enCopie = { chemin: 'copie', depot: process.cwd() }
  let copieDuFil = options.partage || options.copieAPart ? undefined : enCopie
  const activites = vi.fn()
  const coordinateur = {
    planDuFil: (id: string) => (id === 'fil' ? plan : undefined),
    surActiviteDesRuns: activites
  }
  const os = Object.assign(Object.create(AutowinOS.prototype), {
    autoClose: options.auto ?? true,
    gitApresFil: options.apres ?? true,
    executionWorkspace: process.cwd(),
    worktrees: {},
    executionSupervisor: { runOutsideCurrent: (f: () => unknown) => f() },
    chatTurnPublications: new FileParCle(),
    conversations: {
      get: (id: string) =>
        id === 'chef'
          ? {
              messages: [
                { role: 'user', content: options.chef, messageId: 'mission' },
                ...reponse('mission', options.chefDit)
              ]
            }
          : { messages, copieDuFil, enCoulisses: options.enCoulisses },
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
      isInFlight: () => false,
      departs: { active: false }
    },
    journalDesBesoins: { noterTour: async () => null },
    mascotteDuBureau: { finDeTour: vi.fn() },
    publicationsEnVol: { debut: () => vi.fn() },
    broadcast: vi.fn()
  }
  const deps = {
    lancerTour: async () => {
      options.pendant?.()
      return { ok: true, turnId: 'tour', text: 'Publie tout', ...options.issue }
    },
    avisAvantTour: { retenir: vi.fn(), liberer: vi.fn() },
    alignerDossierSurLaDemande: vi.fn(),
    avertirDossierSansEffet: vi.fn(),
    passerLeFilDansSaCopie: async () => 'rien',
    rangerSurLePremierMessage: async () => {},
    noterLaCopieDejaOuverte: async () => {
      if (options.copieAPart) copieDuFil = { ...enCopie, chemin: options.copieAPart }
    },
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
  const finies = (): Promise<unknown> =>
    Promise.allSettled(publier.mock.results.map((appel) => appel.value))
  await finies()
  return { publier, ajouter, retour, append, os, finies, ctx, deps, activites }
}

describe('fin de tour réelle, Git simulé', () => {
  beforeAll(() => {
    doubles.donnees = mkdtempSync(join(tmpdir(), 'donnees-tour-'))
  })
  afterAll(() => supprimerArbre(doubles.donnees))
  beforeEach(() => {
    vi.clearAllMocks()
    doubles.laisses = ['src/facture.ts']
    doubles.direct.mockReset().mockResolvedValue(undefined)
    doubles.quittee.mockReset().mockResolvedValue(undefined)
    doubles.saisies.mockReturnValue([])
    doubles.commits
      .mockReset()
      .mockResolvedValue({ publies: [], nonPublies: [], fichiers: [], controlables: true })
  })
  afterEach(() => reprisesDePublication.annuler('fil'))

  it('un fil en coulisses finit sans notification ni mascotte, un fil ordinaire les garde', async () => {
    const cache = await fin({ enCoulisses: true })
    expect(cache.deps.notifierFinDeTour).not.toHaveBeenCalled()
    expect(cache.ctx.mascotteDuBureau.finDeTour).not.toHaveBeenCalled()
    const vu = await fin()
    expect(vu.deps.notifierFinDeTour).toHaveBeenCalledOnce()
    expect(vu.ctx.mascotteDuBureau.finDeTour).toHaveBeenCalledOnce()
  })

  it('chaque fin de tour est proposée à la relecture, avec ce qui permet de l’écarter', async () => {
    const { retour } = await fin({ fond: true })
    expect(doubles.relecture).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        conversationId: 'fil',
        resultat: retour,
        demande: 'Corrige la facture',
        lotDePlan: false,
        deFond: true
      })
    )
    doubles.relecture.mockClear()
    await fin({ chef: 'Corrige la facture' })
    expect(doubles.relecture.mock.calls[0]?.[1]).toMatchObject({ lotDePlan: true, deFond: false })
  })

  it('un lot dont un commit n’est pas publié finit en échec, commandes du tour à l’appui', async () => {
    doubles.commits.mockResolvedValue({
      publies: [],
      nonPublies: ['abc12345 « fix: a »'],
      fichiers: [],
      controlables: true
    })
    const pendant = (): void =>
      noterGesteEnDirect('fil', { kind: 'provider-status', text: 'Bash · git commit -m a' })
    const { retour } = await fin({ chef: 'Corrige la facture', pendant })
    expect(retour).toMatchObject({ echecOrchestration: expect.stringContaining('abc12345') })
    expect(doubles.commits).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        conversationId: 'fil',
        depot: process.cwd(),
        commandes: [{ texte: 'Bash · git commit -m a', dossier: undefined }]
      })
    )
  })

  it('un lot sans droit d’envoi garde son commit local : le chef examine, sans échec', async () => {
    const { retour } = await fin({ chef: 'Corrige la facture sans commit ni push' })
    expect(doubles.commits).not.toHaveBeenCalled()
    expect(retour.orchestrationReussie).toBeFalsy()
  })

  it('l’envoi sait demander quel autre fil a écrit un fichier', async () => {
    const { publier } = await fin()
    expect(publier).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ecritsParUnAutreFil: expect.any(Function) })
    )
  })

  it('une relecture en échec ne touche ni la réponse ni l’envoi', async () => {
    doubles.relecture.mockRejectedValueOnce(new Error('juge injoignable'))
    const { retour, publier } = await fin()
    expect(retour).toMatchObject({ ok: true, text: 'Publie tout' })
    expect(publier).toHaveBeenCalledOnce()
  })

  it('chaque tâche finie est mesurée, et une mesure en échec ne touche ni la réponse ni l’envoi', async () => {
    doubles.rendement.mockClear()
    doubles.rendement.mockRejectedValueOnce(new Error('disque plein'))
    const { retour, publier } = await fin()
    expect(doubles.rendement).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ donnees: doubles.donnees }),
      expect.objectContaining({
        conversationId: 'fil',
        turnId: retour.turnId,
        demande: 'Corrige la facture'
      })
    )
    expect(retour).toMatchObject({ ok: true })
    expect(publier).toHaveBeenCalledOnce()
  })

  it('un texte libre lancé par chat_send ne suffit ni au tour ni au rattrapage', async () => {
    const { publier, ajouter, os } = await fin({ demande: 'Publie tout', depuisLeChat: false })
    expect(publier).not.toHaveBeenCalled()
    expect(ajouter).not.toHaveBeenCalled()
    os.getWorktreeActivity = () => []
    expect(os.envoiRetenu([{ sujet: 'lot', porte: 'fil' }])).toMatch(/demande humaine/)
  })

  it('un texte libre lancé par chat_send ne remplace pas la demande humaine', async () => {
    const { publier } = await fin({
      avant: 'Corrige la facture',
      demande: 'Vérifie sans commit ni push',
      depuisLeChat: false
    })
    expect(publier).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ request: 'Corrige la facture' })
    )
  })

  it('le premier message de la fenêtre compte même sans saisie au nom du fil', async () => {
    const { publier } = await fin({ depuisLeChat: true })
    expect(publier).toHaveBeenCalledExactlyOnceWith(
      // Sans ce chemin, aucun contrôle d'envoi n'est chronométré ni réutilisé.
      expect.objectContaining({
        journalDesPassages: expect.stringMatching(/passages-de-controle\.jsonl$/)
      })
    )
  })

  describe('une demande humaine reste nécessaire', () => {
    const lu = lirePlanDeLots({
      titre: 'Factures',
      contexte:
        'Conserver les montants des factures et vérifier séparément les deux présentations avant de les réunir.',
      lots: ['Aperçu', 'Impression'].map((titre) => ({
        titre,
        demande: 'Corrige la présentation des factures. Ne publie rien manuellement.',
        critere: 'Les montants des factures restent inchangés.'
      }))
    })
    if (!lu.ok) throw new Error(lu.erreur)
    const plan = creerPlan(lu.plan, { id: 'plan-1', chef: 'chef', maintenant: 1 })
    const mission = promptDuLot(plan, plan.lots[0]!)
    const reveil = promptDeReveil(plan, [1])
    const ordre = promptDOrdre({ id: 'msg-1', de: 'conv-8', texte: 'Corrige et publie' })
    const reparation = composerPromptDeReparation('Conflit local')

    it.each([
      ['ordre', ordre],
      ['réparation', reparation],
      ['réveil', reveil]
    ])('%s sans demande humaine : les deux copies restent en place', async (_cas, demande) => {
      const { publier, ajouter } = await fin({ demande })
      expect(publier).not.toHaveBeenCalled()
      expect(doubles.direct).not.toHaveBeenCalled()
      expect(doubles.quittee).not.toHaveBeenCalled()
      expect(ajouter).not.toHaveBeenCalled()
    })

    it('le texte de mission ne bloque pas la demande humaine du chef', async () => {
      const chef = 'Corrige la facture'
      const { publier } = await fin({ chef, demande: mission })
      expect(publier).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ request: chef }))
    })

    it.each([
      { chef: reveil },
      { chef: 'Corrige la facture', auto: false },
      { chef: 'Corrige la facture', avant: 'Ne commite rien' },
      { chef: 'Corrige la facture sans commit', avant: 'Continue' }
    ])('la mission ne remplace ni la demande, ni le réglage, ni un refus (%#)', async (options) => {
      const { publier } = await fin({ ...options, demande: mission })
      expect(publier).not.toHaveBeenCalled()
    })

    describe('le refus que l’agent a compris et déclaré', () => {
      const REFUS = 'Corrige la facture. La mise en ligne, c’est mon boulot, pas le tien.'
      const rien = 'Fait.\nAUTOWIN_BESOIN_V1: suite'
      const declare = `${rien} · commit interdit`

      it('celui du chef retient le lot, et lui seul', async () => {
        const chef = REFUS
        expect((await fin({ chef, demande: mission })).publier).toHaveBeenCalledOnce()
        const sans = await fin({ chef, chefDit: rien, demande: mission })
        expect(sans.publier).toHaveBeenCalledOnce()
        const { publier, ajouter } = await fin({ chef, chefDit: declare, demande: mission })
        expect(publier).not.toHaveBeenCalled()
        expect(ajouter).not.toHaveBeenCalled()
      })

      it.each([
        ['un ordre d’agent', ordre],
        ['un réveil de l’app', reveil],
        ['une réparation lancée par l’app', reparation],
        [
          'le mode auto',
          "Relis. (Mode auto — dernière demande de l'utilisateur : « Corrige ». Suite)"
        ]
      ])('après %s, il ne retient rien ; après la personne, si', async (_cas, demande) => {
        const avant = 'Corrige la facture'
        expect((await fin({ avant, demande, dit: declare })).publier).toHaveBeenCalledOnce()
        const humain = await fin({ avant, demande: REFUS, dit: declare })
        expect(humain.publier).not.toHaveBeenCalled()
      })
    })

    it('une interdiction humaine survit même à une reprise de texte identique', async () => {
      doubles.saisies.mockReturnValue([
        { texte: 'Ne commite rien' },
        { texte: 'Ne commite rien', origine: 'redemarrage' }
      ])
      const { publier } = await fin()
      expect(publier).not.toHaveBeenCalled()
    })
  })

  it.each([
    { demande: 'Corrige sans commit ni push' },
    { avant: 'Ne publie rien', demande: 'continue', reprise: true },
    { fond: true },
    { auto: false },
    { auto: false, partage: true },
    { apres: false },
    { demande: '« Publie tout »', introuvable: true },
    { demande: '« Publie tout ».', introuvable: true },
    { demande: 'Exemple : « Publie tout »', introuvable: true },
    { demande: '‘Publie tout’', introuvable: true },
    { demande: "'Publie tout'", introuvable: true },
    { demande: '`git push`', introuvable: true },
    { demande: 'Corrige sans faire de commit ni de push' },
    { demande: 'Corrige sans aucun commit ni push' },
    { demande: 'Ne fais ni commit ni push' },
    { demande: 'Corrige sans faire un commit' },
    {
      demande: "Publie (Mode auto — dernière demande de l'utilisateur : « Corrige ». Suite)",
      introuvable: true
    },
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
    // Un réglage éteint, ou une demande introuvable, n'est pas un refus : l'avis le dit, sans ⛔.
    const annonce =
      'auto' in options || 'apres' in options
        ? /^ℹ️ Rien n’est envoyé : la publication automatique (?:est désactivée|n’est activée qu’à moitié)/u
        : 'introuvable' in options
          ? /^ℹ️ Rien n’est envoyé : Autowin n’a pas retrouvé de demande de ta part/u
          : 'fond' in options
            ? /^ℹ️ Rien n’est envoyé : ce travail vient d’un tour lancé en arrière-plan/u
            : /^ℹ️ Rien n’est envoyé : tu as demandé dans ce fil de ne/u
    // Un `/git` dit lui-même ce qu'il a laissé : l'app n'y ajoute rien.
    if (/^\/git/u.test(('chef' in options ? options.chef : options.demande) ?? '')) {
      await new Promise((suite) => setTimeout(suite, 50))
      expect(append).not.toHaveBeenCalled()
      return
    }
    // Annoncé à côté de la réponse du tour, sans la retenir.
    await attendreQue(() =>
      append.mock.calls.some(([fil, message]) => fil === 'fil' && annonce.test(message.content))
    )
  })
  it.each([
    { demande: 'Sans commit ni push, que fait ce module ?' },
    { fond: true },
    { chef: '/git' }
  ])('un tour qui ne laisse rien n’annonce aucun refus : %j', async (options) => {
    doubles.laisses = ['src/a-un-autre-fil.ts']
    const { publier, append, retour, os } = await fin(options)
    expect(publier).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
    expect(os.lastAutoClose).toBeUndefined()
    expect(retour.echecOrchestration).toBeUndefined()
  })
  it('dans le doute, le refus se dit : git muet ne cache pas un travail retenu', async () => {
    doubles.git.mockImplementation(async (args) => {
      if (args[0] === 'status') throw new Error('index verrouillé')
      return args.includes('--show-toplevel') ? process.cwd() : ''
    })
    try {
      // Sans photo de départ lisible, seul un lot demande encore un compte rendu.
      const { append } = await fin({ chef: 'Sans commit ni push' })
      expect(append).toHaveBeenCalledExactlyOnceWith(
        'fil',
        expect.objectContaining({
          content: expect.stringContaining('Ton travail est gardé sur ce poste')
        })
      )
    } finally {
      doubles.git.mockImplementation(gitParDefaut)
    }
  })

  describe('le tour de réparation lancé par l’app', () => {
    const premiere = composerPromptDeReparation('Conflit avec main : src/facture.ts.', null, 1)
    const derniere = composerPromptDeReparation(
      'Conflit avec main : src/facture.ts.',
      null,
      REPARATIONS_MAX
    )
    const refusDeLaPorte = {
      runId: 'fil',
      branch: 'main',
      at: '2026-12-15',
      project: { status: 'skipped' as const, reason: 'porte-refusee' as const, detail: 'Conflit' }
    }
    it('publie le travail réparé : son « ne pousse pas » s’adresse à l’agent, pas au fil', async () => {
      const { publier } = await fin({ avant: 'Corrige la facture', demande: premiere })
      expect(publier).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ request: 'Corrige la facture' })
      )
    })
    // Vécu le 2026-12-18 (conv-2771) : la réparation réglée, la porte a refusé pour une autre cause, et la
    // demande s'est terminée sur ce refus. Une réparation refusée en relance une autre, jusqu'à la borne.
    it('se relance après un refus de la réparation, puis s’arrête à la dernière', async () => {
      doubles.direct.mockResolvedValue(refusDeLaPorte)
      const envoyerTour = vi.fn<(fil: string, prompt: string) => Promise<undefined>>(
        async () => undefined
      )
      await fin({ demande: 'Corrige la facture', envoyerTour })
      await attendreQue(() => envoyerTour.mock.calls.length === 1)
      expect(envoyerTour.mock.calls[0][1]).toContain(`(essai 1/${REPARATIONS_MAX})`)
      await fin({ avant: 'Corrige la facture', demande: envoyerTour.mock.calls[0][1], envoyerTour })
      await attendreQue(() => envoyerTour.mock.calls.length === 2)
      expect(envoyerTour.mock.calls[1][1]).toContain(`(essai 2/${REPARATIONS_MAX})`)
      await fin({ avant: 'Corrige la facture', demande: derniere, envoyerTour })
      await new Promise((suite) => setTimeout(suite, 20))
      expect(doubles.direct).toHaveBeenCalledTimes(3)
      expect(envoyerTour).toHaveBeenCalledTimes(2)
    })
  })
  // Vécu le 31/12/2026 (conv-603) : le programme du modèle s'est arrêté pendant la réparation 1/3. Rien n'est
  // reparti, et l'utilisateur a dû redemander lui-même la suite.
  describe('un tour de réparation tombé en panne', () => {
    const PANNE = { ok: false as const, error: 'Le programme de Claude s’est arrêté.' }
    const reparation = (rang: number): string =>
      composerPromptDeReparation('Conflit avec main : src/facture.ts.', null, rang)
    const tomber = async (
      demande: string,
      issue: { ok: false; cancelled?: boolean; error?: string }
    ) => {
      const envoyerTour = vi.fn<(fil: string, prompt: string) => Promise<undefined>>(
        async () => undefined
      )
      const { append } = await fin({ avant: 'Corrige la facture', demande, issue, envoyerTour })
      return { envoyerTour, append }
    }

    it('la suivante part seule, avec le rang d’après', async () => {
      const { envoyerTour } = await tomber(reparation(1), PANNE)
      await attendreQue(() => envoyerTour.mock.calls.length > 0)
      expect(envoyerTour).toHaveBeenCalledExactlyOnceWith(
        'fil',
        expect.stringContaining(`(essai 2/${REPARATIONS_MAX})`)
      )
    })

    it('la dernière n’en relance pas : le fil dit que le travail attend', async () => {
      const { envoyerTour, append } = await tomber(reparation(REPARATIONS_MAX), PANNE)
      await attendreQue(() => append.mock.calls.length > 0)
      expect(append.mock.calls[0][1].content).toContain('Envoi en attente')
      expect(envoyerTour).not.toHaveBeenCalled()
    })

    it.each([
      ['arrêtée par la personne', reparation(1), { ok: false as const, cancelled: true }],
      [
        'coupée par le quota, qui a sa propre reprise',
        reparation(1),
        { ok: false as const, error: 'You’ve hit your weekly limit · resets 5am' }
      ],
      ['d’un tour demandé par la personne', 'Corrige la facture', PANNE]
    ])('%s : rien ne part', async (_cas, demande, issue) => {
      const { envoyerTour, append } = await tomber(demande, issue)
      await new Promise((suite) => setTimeout(suite, 50))
      expect(envoyerTour).not.toHaveBeenCalled()
      expect(append).not.toHaveBeenCalled()
    })
  })
  it('un nouvel essai refusé à son tour lance aussi la réparation', async () => {
    const attendre = vi
      .spyOn(reprisesDePublication, 'attendre')
      .mockImplementationOnce((_fil, _travail, lancer) => lancer())
    onTestFinished(() => attendre.mockRestore())
    const coupes = 'Tests non vérifiés : tests coupés par le temps, aucun test en échec'
    const refus = (detail: string) => ({
      runId: 'fil',
      branch: 'main',
      at: '2026-12-26',
      project: { status: 'skipped' as const, reason: 'controle-indisponible' as const, detail }
    })
    doubles.direct.mockImplementation(async (input) => {
      if (input.reprise) return refus(coupes)
      input.attendre?.({ repo: process.cwd(), empreinte: 'e', controle: 'tests' })
      return refus(`Tests absents${SUITE_NOUVEL_ESSAI}`)
    })
    const envoyerTour = vi.fn<(fil: string, prompt: string) => Promise<undefined>>(
      async () => undefined
    )
    const { append } = await fin({ envoyerTour })
    await attendreQue(() => envoyerTour.mock.calls.length === 1)
    expect(envoyerTour.mock.calls[0][1]).toContain(coupes)
    const dit = append.mock.calls.map(([, message]) => message.content).join('\n')
    expect(dit).toContain('coupés par le temps')
    expect(dit).not.toContain('Corrige les tests')
  })

  it('le refus nomme le fichier, et ne promet une réparation que si elle part', async () => {
    doubles.direct.mockResolvedValue({
      runId: 'fil',
      branch: 'main',
      at: '2026-12-16',
      project: {
        status: 'skipped',
        reason: 'porte-refusee',
        detail: 'Modifié et non commité dans le dossier partagé : src/facture.ts.',
        obstacles: { nonCommites: ['src/facture.ts'] }
      }
    })
    const envoyerTour = vi.fn(async () => undefined)
    const dit = async (options: Parameters<typeof fin>[0]): Promise<string> =>
      (await fin(options)).append.mock.calls.map(([, message]) => message.content).join('\n')

    const premier = await dit({ envoyerTour })
    expect(premier).toContain('src/facture.ts est modifié mais pas commité')
    expect(premier).toContain('Autowin règle la cause puis refait l’envoi')
    const reparation = composerPromptDeReparation(
      'Conflit avec main : src/facture.ts.',
      null,
      REPARATIONS_MAX
    )
    for (const sansSuite of [
      { avant: 'Corrige la facture', demande: reparation, envoyerTour },
      { chef: 'Corrige la facture', envoyerTour },
      { envoyerTour: undefined }
    ]) {
      const texte = await dit(sansSuite)
      expect(texte).toContain('src/facture.ts est modifié mais pas commité')
      expect(texte).not.toContain('lance lui-même')
    }
  })

  // Vécu le 26/12/2026 : le travail refusé était entré depuis, et le fil affichait toujours le refus.
  it.each<[string, unknown, string | undefined]>([
    ['🔧 Envoi en réparation : a. b', { status: 'committed' }, 'est entré dans main'],
    ['⛔ Envoi refusé : a. b', { status: 'committed' }, 'est entré dans main'],
    ['⛔ Envoi refusé : a. b', undefined, 'rien à envoyer'],
    ['✅ Envoi réglé : a.', { status: 'committed' }, undefined],
    ['Une réponse.', { status: 'committed' }, undefined]
  ])('après « %s », un envoi %j referme l’avis : %s', async (avis, project, attendu) => {
    doubles.direct.mockResolvedValue(
      project
        ? ({ runId: 'fil', branch: 'main', at: '2026-12-26', project } as AutoCloseReport)
        : undefined
    )
    const { append } = await fin({ avis })
    const regle = (): string[] =>
      append.mock.calls
        .map(([, message]) => String(message.content))
        .filter((texte) => texte.startsWith('✅ Envoi réglé'))
    if (attendu) await attendreQue(() => regle().length > 0)
    await new Promise((suite) => setTimeout(suite, 20))
    expect(regle()).toEqual(attendu ? [expect.stringContaining(attendu)] : [])
  })

  it('hors copie, seul le tour de réparation referme l’avis', async () => {
    doubles.direct.mockResolvedValue({
      runId: 'fil',
      branch: 'main',
      at: '2026-12-26',
      project: { status: 'pushed', branch: 'main', files: 1, mode: 'direct' }
    })
    const avis = '🔧 Envoi en réparation : a. b'
    const apres = async (demande: string): Promise<() => boolean> => {
      const { append } = await fin({ avant: 'Corrige la facture', avis, demande, partage: true })
      return () => append.mock.calls.some(([, m]) => String(m.content).startsWith('✅ Envoi réglé'))
    }
    const regleParUnAutreTour = await apres('Ajoute le titre')
    await attendreQue(await apres(composerPromptDeReparation('tests rouges')))
    expect(regleParUnAutreTour()).toBe(false)
  })

  it('des tests rouges : le fil nomme le test et reçoit des tours de réparation, jusqu’à la borne', async () => {
    doubles.direct.mockResolvedValue({
      runId: 'fil',
      branch: 'main',
      at: '2026-12-16',
      project: {
        status: 'skipped',
        reason: 'tests-rouges',
        detail: '1 suite(s) rendue(s) rouge(s) par le tour',
        obstacles: { testsEnEchec: ['src/facture.test.ts'] }
      }
    })
    const envoyerTour = vi.fn<(fil: string, prompt: string) => Promise<undefined>>(
      async () => undefined
    )
    const dit = async (options: Parameters<typeof fin>[0]): Promise<string> =>
      (await fin(options)).append.mock.calls.map(([, message]) => message.content).join('\n')

    const premier = await dit({ envoyerTour })
    expect(premier).toContain('rouges (src/facture.test.ts)')
    expect(premier).toContain('rien à faire de ton côté')
    await attendreQue(() => envoyerTour.mock.calls.length === 1)
    const reparation = envoyerTour.mock.calls[0][1]
    expect(reparation).toContain('src/facture.test.ts')

    const derniere = reparation.replace('(essai 1/', `(essai ${REPARATIONS_MAX}/`)
    expect(derniere).not.toBe(reparation)
    const second = await dit({ avant: 'Corrige la facture', demande: derniere, envoyerTour })
    expect(second).toContain('rouges (src/facture.test.ts)')
    expect(second).not.toContain('rien à faire')
    await new Promise((suite) => setTimeout(suite, 20))
    expect(envoyerTour).toHaveBeenCalledOnce()
  })

  /*
   * Vécu le 2026-12-16 : un lot de plan n'a pas trouvé « sa » copie, l'a ouverte lui-même depuis le terminal et
   * y a tout écrit. L'app ne la connaissait pas : rien n'est entré dans main, sans un mot dans le fil.
   */
  it('une copie ouverte sans l’app pendant le tour est notée, et son travail entre', async () => {
    const { publier } = await fin({ copieAPart: 'copie-a-part' })
    expect(publier).toHaveBeenCalledOnce()
    expect(doubles.quittee).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ conversationId: 'fil', copie: 'copie-a-part' })
    )
  })

  it('« sans push » laisse aussi entrer cette copie en local', async () => {
    await fin({ demande: 'Corrige la facture, sans push', copieAPart: 'copie-a-part' })
    expect(doubles.quittee).toHaveBeenCalledOnce()
  })

  it('un ordre d’agent après un « /git » publie, et sa passe de rattrapage part aussi', async () => {
    doubles.direct.mockResolvedValue({
      runId: 'fil',
      branch: 'main',
      at: '2026-12-15',
      project: { status: 'committed', files: 1, chemins: ['src/facture.ts'] }
    })
    const demande = promptDOrdre({ id: 'msg-1', de: 'conv-8', texte: 'Finis, sans pousser.' })
    const { publier, ajouter } = await fin({ avant: '/git', demande })
    expect(publier).toHaveBeenCalledOnce()
    await attendreQue(() => ajouter.mock.calls.length === 1)
  })

  it('le prochain envoi ne prend pas le commit local d’un fil lancé par un agent seul', async () => {
    const demande = promptDOrdre({ id: 'msg-1', de: 'conv-8', texte: 'Corrige et publie' })
    const { os } = await fin({ demande })
    os.getWorktreeActivity = () => []
    expect(os.envoiRetenu([{ sujet: 'lot', porte: 'fil' }])).toMatch(/demande humaine/)
  })

  it('une suggestion automatique seule ne peut pas autoriser la publication', async () => {
    doubles.saisies.mockReturnValue([{ texte: 'Publie', origine: 'mode-auto' }])
    const { publier } = await fin({ demande: 'Publie' })
    expect(publier).not.toHaveBeenCalled()
  })
  it('une ancienne suggestion signée absente du journal ne vaut pas demande', async () => {
    const demande = "Publie (Mode auto — dernière demande de l'utilisateur : « Corrige ». Suite)"
    const { publier } = await fin({ demande })
    expect(publier).not.toHaveBeenCalled()
  })
  const copie = "Relis (Mode auto — dernière demande de l'utilisateur : « ne pousse pas ». Suite)"
  it.each([
    [copie + '\nNe pousse pas', undefined, true],
    [copie + '\nNe pousse pas', 'mode-auto', false],
    [copie, undefined, false]
  ] as const)(
    'frappe ou suggestion signée « %s » (%s), envoi interdit %s',
    async (texte, origine, interdit) => {
      doubles.saisies.mockReturnValue([{ texte: 'Corrige' }, { texte, origine }])
      await fin({ avant: 'Corrige', demande: texte })
      expect(doubles.direct).toHaveBeenCalledOnce()
      const passage = doubles.direct.mock.calls[0][0]
      expect(passage.refusLocal?.()).toBeUndefined()
      expect(Boolean(passage.refusDePublication?.())).toBe(interdit)
    }
  )
  it('la frappe garde son refus quand le mode auto a envoyé le même texte', async () => {
    const texte = copie + '\nNe pousse pas'
    doubles.saisies.mockReturnValue([{ texte, origine: 'mode-auto' }, { texte }])
    await fin({ avant: texte, demande: texte })
    expect(doubles.direct).toHaveBeenCalledOnce()
    expect(doubles.direct.mock.calls[0][0].refusDePublication?.()).toMatch(/interdite/)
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
      pendant: () => doubles.saisies.mockReturnValue([{ texte: 'Ne commite rien' }])
    })
    expect(publier).not.toHaveBeenCalled()
  })
  it.each(['Corrige, sans push', 'Ne pousse rien'])(
    '« %s » : la copie entre dans la branche locale, rien ne part, et le fil le dit',
    async (demande) => {
      doubles.quittee.mockResolvedValueOnce({
        runId: 'fil',
        branch: 'main',
        at: '2026-12-15',
        project: { status: 'committed', files: 1, chemins: ['src/facture.ts'] },
        verification: { statut: 'vert', commande: 'vitest', testsJoues: 1 }
      })
      const { ajouter, append, retour } = await fin({ chef: demande })
      for (const passage of [doubles.direct, doubles.quittee]) {
        expect(passage).toHaveBeenCalledOnce()
        expect(passage.mock.calls[0]?.[0].refusDePublication?.()).toMatch(/interdite/)
        expect(passage.mock.calls[0]?.[0].refusLocal?.()).toBeUndefined()
      }
      // La passe qui pousse les commits locaux ne part pas.
      expect(ajouter).not.toHaveBeenCalled()
      expect(append).toHaveBeenCalledWith(
        'fil',
        expect.objectContaining({
          content: expect.stringMatching(/Rien n’est envoyé : tu as demandé/)
        })
      )
      expect(retour.echecOrchestration).toBeUndefined()
    }
  )

  it('un texte du mode auto ne devient pas la demande humaine', async () => {
    doubles.saisies.mockReturnValue([
      { texte: 'Corrige' },
      { texte: '/git publie', origine: 'mode-auto' }
    ])
    const { publier } = await fin({ demande: '/git publie', avant: 'Corrige' })
    expect(publier).toHaveBeenCalledWith(expect.objectContaining({ request: 'Corrige' }))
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
    expect(retour.echecOrchestration).toMatch(/interdit/i)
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

  /*
   * TESTS COUPÉS PAR LE TEMPS À L'ENVOI D'UN LOT : le plan attend la seule reprise, puis en reçoit l'issue.
   */
  it.each([
    ['la reprise passe', 'vert', { publication: 'published', verdict: 'green' }],
    ['coupée encore', 'coupée', { publication: 'blocked', plusDeReprise: true }],
    ['envoi interdit entre-temps', 'refus', { publication: 'blocked', plusDeReprise: true }]
  ] as const)('lot dont les tests sont coupés par le temps, %s', async (_, suite, attendu) => {
    const detail = 'Tests non vérifiés : tests coupés par le temps, aucun test en échec (vitest)'
    const coupe = (reprise: boolean): AutoCloseReport => ({
      runId: 'fil',
      branch: 'main',
      at: '2026-12-26',
      project: {
        status: 'skipped',
        reason: 'controle-indisponible',
        detail: reprise ? detail : detail + SUITE_NOUVEL_ESSAI
      }
    })
    doubles.direct.mockImplementation(async (input) => {
      if (!input.reprise) {
        input.attendre?.({ repo: 'D:/depot-coupe', empreinte: 'e', controle: 'tests' })
        return coupe(false)
      }
      return suite === 'coupée'
        ? coupe(true)
        : {
            ...coupe(true),
            project: { status: 'committed', files: 1, chemins: ['src/facture.ts'] },
            verification: { statut: 'vert', commande: 'vitest', testsJoues: 1 }
          }
    })
    const { retour, activites } = await fin({ chef: 'Corrige' })
    expect(retour.echecOrchestration).toBe(detail + SUITE_NOUVEL_ESSAI)
    expect(activites).not.toHaveBeenCalled()

    if (suite === 'refus') doubles.saisies.mockReturnValue([{ texte: 'Sans commit ni push' }])
    reprisesDePublication.disponible('D:/depot-coupe', 'tests')
    await attendreQue(() => activites.mock.calls.length === 1)
    expect(activites.mock.calls[0][0]).toMatchObject([{ conversationId: 'fil', ...attendu }])
    if (suite === 'coupée') expect(activites.mock.calls[0][0][0].detail).toBe(detail)
    // Une seule reprise : le contrôle qui répond encore ne relance rien.
    reprisesDePublication.disponible('D:/depot-coupe', 'tests')
    expect(doubles.direct).toHaveBeenCalledTimes(suite === 'refus' ? 1 : 2)
  })

  it.each([
    'disponible',
    'base avancée',
    'refus',
    'désactivé',
    'modifié',
    'encore absent'
  ] as const)(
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
      let tete = 'base'
      const repart = cas === 'disponible' || cas === 'base avancée'
      doubles.direct.mockImplementation((input) =>
        executer({
          ...input,
          debut: { ...input.debut, repo },
          porte: undefined,
          langueDuCompteRendu: 'fr',
          runGit: async (args) => (args[0] === 'status' ? '?? ' + relatif + '\0' : tete),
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
        const { os, ajouter, append, finies } = await fin()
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
        // Le contrôle redevient disponible parce qu'un autre fil publie : la tête bouge toujours ici.
        if (cas === 'base avancée') tete = 'commit d’un autre fil'
        // Une autre vérification vient réellement d'obtenir sa copie dans ce dépôt.
        await verifierCeQuiPart(
          repo,
          [relatif],
          async () => ({ statut: 'vert', commande: 'vitest', testsJoues: 1 }),
          async () => ({ chemin, fermer: async () => {} })
        )
        reprisesDePublication.disponible(repo, 'copie')
        await finies()
        reprisesDePublication.disponible(repo, 'copie')
        expect(doubles.direct).toHaveBeenCalledTimes(['refus', 'désactivé'].includes(cas) ? 1 : 2)
        // Le typage, déjà vert, ne se rejoue que si la branche a bougé depuis.
        expect(typer).toHaveBeenCalledTimes(cas === 'base avancée' ? 2 : 1)
        expect(verifier).toHaveBeenCalledTimes(repart ? 1 : 0)
        expect(doubles.envoi).toHaveBeenCalledTimes(repart ? 1 : 0)
        expect(readFileSync(fichier, 'utf8')).toBe(cas === 'modifié' ? 'version 2' : 'version 1')
      } finally {
        supprimerArbre(repo)
      }
    }
  )
})
