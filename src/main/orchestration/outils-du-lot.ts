import { isPipelinePhase } from '../../shared/pipeline-phases'
import { lireProprietairesDeFichiers } from '../fichiers/proprietaire-fichier'
import { estServeurDev, getSqlCatalogConfig } from '../prod/sql-read-catalog'
import type { Message, SendOptions, SendResult, StreamChunk } from '../providers/types'
import type { LanceurCommandeSkill, SpecCommandeSkill } from '../skills/skill-node-tools'
import {
  demarrerServeurOutilsNoeudSkill,
  libelleAppelObserve,
  porteLesOutilsNatifs,
  type PerimetreOutils
} from '../skills/skill-node-mcp'
import type { OrchestrationStep } from './orchestrator-contrats'

/**
 * LES LECTURES DE L'APP SERVIES À TOUTE ÉTAPE, lot ou non : relire un fil cité par la demande, chercher
 * dans le Brain, savoir à qui est un fichier avant d'écrire. Sans elles, une étape fouillait
 * `conversations.json` sur le disque, qui n'a pas les fils récents, ou s'en passait. `brain_read` n'y est
 * pas : `brain_query` donne le chemin, et l'étape lit la note entière avec `Read` (choix écrit dans
 * `brain-condenseur.ts`).
 */
export const LECTURES_D_UNE_ETAPE = [
  'conversation_read',
  'conversation_search',
  'brain_query',
  'proprietaire_fichier'
] as const

/**
 * SERVIS À TOUTE ÉTAPE, lot ou non : les lectures, et de quoi dire en une phrase ce qui gêne le travail.
 * C'est pendant un run que beaucoup de gênes apparaissent, et son agent n'avait personne à qui les
 * dire. Cet outil n'écrit que dans la liste de Réglages › Diagnostic.
 */
export const OUTILS_DE_TOUTE_ETAPE = [...LECTURES_D_UNE_ETAPE, 'signaler_gene'] as const

/**
 * LES ÉTAPES D'UN RUN DE LOT PEUVENT EN PLUS ÉCRIRE AU CHEF.
 *
 * La demande d'un lot leur dit « bloqué par une information que seul le chef détient ? envoie-lui une question avec
 * ecrire_a_un_fil » : sans l'outil, l'agent du build laissait sa question dans son bilan, que le
 * chef ne lisait qu'une fois le lot en échec. Les lots d'un plan travaillent en même temps sur le
 * même dépôt : proprietaire_fichier leur dit, avant d'écrire, quel autre run ou fil tient déjà un
 * fichier. La demande du lot lui dit aussi de noter une décision qui vaut pour les autres lots avec
 * plan_de_lots : l'étape le reçoit, borné aux gestes d'un lot (`ACTIONS_DU_PLAN_D_UNE_ETAPE`). La
 * garde du terminal refuse sqlcmd et renvoie vers sql_query : l'étape le reçoit aussi, borné aux
 * serveurs de développement (`refusDeLectureSql`). Ces outils seulement, signés du fil du lot. Le
 * juge reste privé de tout outil : il rend un verdict sur l'artefact.
 */
export const OUTILS_ETAPE_DE_LOT = [
  'ecrire_a_un_fil',
  'plan_de_lots',
  'sql_query',
  ...OUTILS_DE_TOUTE_ETAPE
] as const

/** Les actions de plan_de_lots ouvertes à un lot ; les autres sont des gestes du chef. */
const ACTIONS_DU_PLAN_D_UNE_ETAPE = ['noter', 'etat']

const refusHors = (nom: string, servis: readonly string[]): string =>
  `REFUSÉ — \`${nom}\` est indisponible depuis cette étape : seuls ${servis.join(', ')} y sont servis. L'appel n'a pas eu lieu.`

/**
 * Le plus large, celui d'un lot : `lanceurDuLot` le resserre pour un fil hors plan. Le refus nomme les
 * outils que CE lanceur sert, sinon il annoncerait ceux d'un lot à une étape qui ne les a pas.
 */
function perimetreDeLEtape(lanceur: LanceurCommandeSkill): PerimetreOutils {
  const noms = new Set(lanceur.catalogue?.().map((spec) => spec.name))
  const servis = OUTILS_ETAPE_DE_LOT.filter((nom) => noms.has(nom))
  return { outils: OUTILS_ETAPE_DE_LOT, refus: (nom) => refusHors(nom, servis) }
}

/** L'action demandée à plan_de_lots, lue comme le coordinateur la lit (`CoordinateurDesPlans.outil`). */
function actionDuPlan(args: Record<string, unknown>): string {
  if (typeof args.action === 'string' && args.action.trim()) return args.action.trim()
  return args.plan !== undefined ? 'deposer' : 'etat'
}

/**
 * Un lot tourne sans l'utilisateur : personne n'y clique l'accord qu'exige une base de production, et
 * le serveur pris par défaut est celui du catalogue, la production. Seuls les `devServers` s'y lisent.
 */
function refusDeLectureSql(args: Record<string, unknown>): string | undefined {
  // Relit le catalogue s'il a changé depuis le démarrage, comme la commande elle-même.
  const serveurs = getSqlCatalogConfig()?.devServers ?? []
  const vise = typeof args.server === 'string' ? args.server : ''
  if (estServeurDev(vise)) return undefined
  return (
    `REFUSÉ — depuis une étape d'un lot, sql_query ne lit que les serveurs de développement ` +
    `(${serveurs.join(' ; ') || 'aucun déclaré dans sql-catalog.json'}) : donne l'argument \`server\`` +
    `${vise ? `, « ${vise} » n'en est pas un` : ''}. L'appel n'a pas eu lieu.`
  )
}

/**
 * Le lanceur des étapes d'un run lancé par `fil` : les outils d'un lot, ou ceux de toute étape si ce
 * fil n'en est pas un. Rien sans fil.
 *
 * L'expéditeur est le fil du run, posé ici et jamais lu dans les arguments de l'agent : c'est la
 * même règle que dans le chat, où l'app signe le message du fil de l'appel.
 *
 * `dossier` est celui de l'étape, la copie de son run. proprietaire_fichier y répond, lu sur place :
 * par le bus, la commande lirait le dossier du FIL, où la copie du run n'est qu'une copie parmi
 * d'autres, et l'agent lirait son propre travail comme celui d'un autre run.
 */
export function lanceurDuLot(
  fil: string | undefined,
  deps: {
    estUnLot: (fil: string) => boolean
    exec: (
      name: string,
      args: Record<string, unknown>,
      fil: string
    ) => ReturnType<LanceurCommandeSkill['exec']>
    catalogue: () => SpecCommandeSkill[]
  },
  dossier?: string
): LanceurCommandeSkill | undefined {
  if (!fil) return undefined
  const servis: readonly string[] = deps.estUnLot(fil) ? OUTILS_ETAPE_DE_LOT : OUTILS_DE_TOUTE_ETAPE
  return {
    // Seconde barrière : le serveur refuse déjà tout nom hors périmètre, le lanceur aussi.
    exec: async (name, args) => {
      if (!servis.includes(name)) return { ok: false, error: refusHors(name, servis) }
      if (name === 'plan_de_lots' && !ACTIONS_DU_PLAN_D_UNE_ETAPE.includes(actionDuPlan(args)))
        return {
          ok: false,
          error: `REFUSÉ — plan_de_lots action « ${actionDuPlan(args)} » est un geste du chef : depuis une étape d'un lot, seules « noter » et « etat » sont servies. Une question au chef passe par ecrire_a_un_fil. L'appel n'a pas eu lieu.`
        }
      const refusSql = name === 'sql_query' ? refusDeLectureSql(args) : undefined
      if (refusSql) return { ok: false, error: refusSql }
      if (name !== 'proprietaire_fichier' || !dossier) return deps.exec(name, args, fil)
      try {
        const data = await lireProprietairesDeFichiers({
          workspace: dossier,
          chemins: args.chemins,
          conversationId: fil
        })
        return { ok: true, data }
      } catch (erreur) {
        return { ok: false, error: erreur instanceof Error ? erreur.message : String(erreur) }
      }
    },
    catalogue: () => deps.catalogue().filter((spec) => servis.includes(spec.name))
  }
}

/** L'appel est-il celui d'une étape (hors juge) qui peut recevoir les outils par le canal natif ? */
export function etapeQuiRecoitLesOutilsDuLot(fournisseur: string, opts: SendOptions): boolean {
  const phase = opts.execution?.phaseAppelante
  return (
    phase !== undefined &&
    isPipelinePhase(phase) &&
    phase !== 'judge' &&
    // Un nœud skill porte déjà les siens.
    !opts.skillNodeTools &&
    porteLesOutilsNatifs(fournisseur)
  )
}

/** Le même registre, dont seul l'envoi change : le reste lui est délégué tel quel. */
export function registreQuiEnvoieAvec<R extends object, E>(
  registre: R,
  envoyer: E
): R & { send: E } {
  return new Proxy(registre, {
    get(cible, cle) {
      if (cle === 'send') return envoyer
      const valeur = Reflect.get(cible, cle, cible)
      return typeof valeur === 'function' ? valeur.bind(cible) : valeur
    }
  }) as R & { send: E }
}

interface RegistreQuiEnvoie {
  send(
    id: string,
    messages: Message[],
    opts?: SendOptions,
    onChunk?: (c: StreamChunk) => void
  ): Promise<SendResult>
}

/**
 * Le registre du run, dont les envois d'étape portent les outils de l'app (ceux d'un lot, ou de toute étape).
 *
 * Posé sur le registre et non sur chaque chemin : une étape build part par le chemin simple, par
 * plusieurs modèles en parallèle ou découpée en sous-tâches, et les trois passent par `send`. Le
 * serveur vit le temps d'un envoi, comme celui d'un nœud skill. `lanceur` est relu à chaque envoi,
 * avec le dossier de l'étape : un fil devient ou cesse d'être un lot pendant la vie de l'app.
 */
export function registreAvecOutilsDuLot<R extends RegistreQuiEnvoie>(
  registre: R,
  lanceur: (dossier: string | undefined) => LanceurCommandeSkill | undefined,
  push?: (s: OrchestrationStep) => void
): R {
  const tracer = (detail: string): void => push?.({ step: 'exec', role: 'subagent', detail })
  const envoyer: RegistreQuiEnvoie['send'] = async (id, messages, opts = {}, onChunk) => {
    const outils = etapeQuiRecoitLesOutilsDuLot(id, opts) ? lanceur(opts.execution?.cwd) : undefined
    if (!outils) return registre.send(id, messages, opts, onChunk)
    const phase = opts.execution?.phaseAppelante ?? ''
    let serveur: Awaited<ReturnType<typeof demarrerServeurOutilsNoeudSkill>>
    try {
      serveur = await demarrerServeurOutilsNoeudSkill(outils, {
        perimetre: perimetreDeLEtape(outils),
        observer: (appel) => tracer(libelleAppelObserve(appel, phase))
      })
    } catch (error) {
      // L'étape part sans l'outil, comme avant, et la privation est dite.
      tracer(
        `outils de l’app indisponibles pour ${phase} : ${error instanceof Error ? error.message : String(error)}`
      )
      return registre.send(id, messages, opts, onChunk)
    }
    tracer(`outils de l’app servis à ${phase} : ${serveur.nomsExposes().join(', ')}`)
    try {
      return await registre.send(
        id,
        messages,
        {
          ...opts,
          skillNodeTools: {
            mcpConfig: serveur.configMcp(),
            allowedTools: serveur.nomsExposes(),
            sansServeursUtilisateur: true
          }
        },
        onChunk
      )
    } finally {
      await serveur.arreter()
    }
  }
  return registreQuiEnvoieAvec(registre, envoyer)
}
