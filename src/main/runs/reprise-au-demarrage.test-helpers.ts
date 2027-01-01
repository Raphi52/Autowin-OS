import ts from 'typescript'
import { vi } from 'vitest'
import {
  analyser,
  chercher,
  declaration,
  evaluer,
  lireLeCode
} from '../app/structure-du-code.test-helpers'
import {
  admitLiveReattachment,
  electStartupOrchestrationResumes,
  type OrchestrationRunState
} from './orchestration-state'
import { StartupResumeQueue } from './startup-resume-queue'
import type { ResumeAction } from './run-reattach'

const declare =
  (nom: string) =>
  (instruction: ts.Statement): boolean =>
    ts.isVariableStatement(instruction) &&
    instruction.declarationList.declarations.some((d) => d.name.getText() === nom)

/** Les instructions d'`index.ts` de `debut` à `fin` comprises, prises au même niveau, en une fonction. */
function passage(
  debut: (instruction: ts.Statement) => boolean,
  fin: (instruction: ts.Statement) => boolean
): ts.Expression {
  const index = lireLeCode('src/main/index.ts')
  const niveaux = [index, ...chercher(index, ts.isBlock)]
  const instructions = niveaux.find((niveau) => niveau.statements.some(debut))?.statements ?? []
  const premiere = instructions.findIndex(debut)
  const derniere = instructions.findIndex(fin)
  if (premiere < 0 || derniere < premiere)
    throw new Error('passage introuvable, ou dans le désordre, dans src/main/index.ts')
  const corps = instructions
    .slice(premiere, derniere + 1)
    .map((instruction) => instruction.getText())
    .join('\n')
  return declaration(analyser(`const jouer = async () => {\n${corps}\n}`), 'jouer')
}

/**
 * LE DÉMARRAGE JUSQU'AU NOYAU, JOUÉ : de la racine de données à la construction du noyau. Rend les gestes
 * dans l'ordre ; `process.exit` arrête tout, comme le vrai.
 */
export async function jouerLeDemarrage(reglages: {
  verrou: boolean
  empaquetee: boolean
}): Promise<string[]> {
  const gestes: string[] = []
  const noter =
    (geste: string, rendu?: unknown) =>
    (...args: unknown[]): unknown => (
      gestes.push([geste, ...args.filter((a) => typeof a === 'string')].join(' ')),
      rendu
    )
  const ARRET = new Error('processus arrêté')
  const valeurs = {
    appDataRoot: 'racine',
    createAutowinAppDataRoot: noter('dossier créé', 'racine-reelle'),
    app: {
      isPackaged: reglages.empaquetee,
      setPath: noter('chemin posé'),
      getPath: () => 'racine-reelle',
      requestSingleInstanceLock: noter('verrou demandé', reglages.verrou),
      quit: () => undefined,
      on: () => undefined
    },
    process: {
      env: {},
      exit: () => {
        gestes.push('arrêt')
        throw ARRET
      }
    },
    configureAutowinAppDataBase: noter('écriture : base'),
    ensureAutowinAppData: noter('écriture : dossiers', 'racine'),
    configureSessionMemoryEcho: noter('écriture : mémoire'),
    configureRememberDepositStore: noter('écriture : dépôts'),
    join: (...morceaux: string[]) => morceaux.join('/'),
    AutowinOS: class {
      constructor() {
        gestes.push('noyau construit')
      }
    }
  }
  const jouer = evaluer(passage(declare('canonicalAppDataRoot'), declare('os')), valeurs)
  await (jouer as () => Promise<void>)().catch((erreur: unknown) => {
    if (erreur !== ARRET) throw erreur
  })
  return gestes
}

/**
 * LA REPRISE DU DÉMARRAGE, JOUÉE. `index.ts` lance l'application dès qu'on l'importe : ce passage — de
 * l'élection des doublons à la fin de la boucle sur les runs à reprendre — est pris dans son code et
 * exécuté avec le noyau, le fil et le moteur ci-dessous. Le tri, la file et l'admission sont les vrais.
 */
const passageDeReprise = (): ts.Expression =>
  passage(
    declare('resumeElection'),
    (i) => ts.isForOfStatement(i) && i.expression.getText() === 'resumableRuns'
  )

type Attente = (
  sonder: () => Promise<ResumeAction>,
  pause: unknown,
  plafond: unknown,
  avancement: () => Promise<number | undefined>
) => Promise<ResumeAction>

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- le type rendu est celui des doubles, déduit
export async function jouerLaRepriseAuDemarrage(
  runs: OrchestrationRunState[],
  reglages: {
    /** Ce que l'app conclut de chaque run en le trouvant. */
    action: ResumeAction
    /** Ce que l'attente finit par conclure ; une fonction remplace toute l'attente. */
    fin?: ResumeAction | Attente
    conversation?: unknown
    valeurs?: Record<string, unknown>
  }
) {
  /** Tout ce que la reprise a fait, dans l'ordre. */
  const gestes: string[] = []
  const noter =
    (geste: string) =>
    (...args: unknown[]): void =>
      void gestes.push([geste, ...args.filter((a) => typeof a === 'string')].join(' '))
  const tour = {
    begin: noter('tour ouvert'),
    succeed: noter('tour clos'),
    fail: noter('tour en échec')
  }
  const ouvrirUnTour = vi.fn((_options: Record<string, unknown>) => tour)
  const broadcast = vi.fn((_evenement: Record<string, unknown>) => undefined)
  const { fin = 'relancer' } = reglages
  const silencieux = { log: () => undefined, warn: () => undefined }
  const valeurs = {
    resumableRuns: runs,
    electStartupOrchestrationResumes,
    admitLiveReattachment,
    StartupResumeQueue,
    FILS_EN_PARALLELE_MAX: 4,
    creerRelanceDeRunReprenable: () => async (run: OrchestrationRunState) =>
      noter('relance')(run.runId),
    createOrchestrateTurnPersistence: ouvrirUnTour,
    broadcast,
    resumeActionFor: () => (gestes.push('run examiné'), reglages.action),
    waitUntilRunCanResume: vi.fn(typeof fin === 'function' ? fin : async () => fin),
    appelChatReprisPourTour: () => false,
    tailJournalOnce: async (_chemin: string, offset: number) => ({ offset }),
    relayerRunRepris: () => undefined,
    recapMessage: () => undefined,
    summarizeJournal: () => ({ coverage: { lostProof: 0 } }),
    activeChatTurns: { departs: { passer: async () => undefined } },
    bus: { suivreTravailRepris: () => undefined },
    suiviDuPlan: { agentRepris: () => undefined, repriseEnFile: () => undefined },
    randomUUID: () => 'tour-neuf',
    os: {
      resumableOrchestrations: () => runs,
      resumableOrchestrationsHorsFil: async () => runs,
      suppressDuplicateOrchestrationPipeline: noter('doublon écarté'),
      forgetResumableOrchestration: noter('point retiré'),
      terminalizeAbandonedOrchestration: noter('run clos'),
      rememberAgentOffsets: () => undefined,
      onMurDeQuota: () => undefined,
      conversations: { get: () => reglages.conversation }
    },
    console: silencieux,
    Map,
    Set,
    Date,
    Math,
    Promise,
    Boolean,
    ...reglages.valeurs
  }
  await (evaluer(passageDeReprise(), valeurs) as () => Promise<void>)()
  await Promise.all(valeurs.waitUntilRunCanResume.mock.results.map(({ value }) => value))
  // La file se règle en quelques tours de boucle, sans horloge.
  for (let n = 0; n < 5; n++) await new Promise((suite) => setImmediate(suite))
  return { gestes, ouvrirUnTour, broadcast, attente: valeurs.waitUntilRunCanResume }
}
