/**
 * LA FIN D'UN RUN — publier son travail dans la base, ou le retenir sans le perdre.
 *
 * UNE SEULE PORTE VERS LA BASE : `fusionner`, qui fait attendre son tour à chaque fusion. Fin de run,
 * reprise après incident et arbitrage d'un conflit y passent tous ; il n'existe aucune voie synchrone, qui
 * entrerait dans la base pendant qu'une autre fusion y écrit.
 *
 * Invariant : aucun chemin de refus n'efface du travail. Un travail refusé garde sa copie, ou une adresse
 * git durable quand la copie est rangée.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { estVerrouGitTenu, motifDeBlocagePublication } from '../../shared/blocage-git-verrou'
import { raisonDeLErreur } from '../../shared/raison-de-l-erreur'
import type {
  WorktreeConflictResolutionChoice,
  WorktreeConflictResolutionResult,
  WorktreeState
} from '../../shared/worktree-activity-model'
import { avancesDesLots, reposerSurLaBranche } from '../git/avance-des-lots'
import { cleDuProjet, entreesParProjet } from '../git/file-par-projet'
import { leverVerrouIndexOrphelin } from '../git/verrou-index-orphelin'
import { ESSAIS_MAX } from './delai-de-reprise'
import { refusDefinitif } from './repechage-automatique'
import type { RecensementDesTravaux } from './run-worktree-recensement'
import {
  fichiersModifies,
  type CopiesDesRuns,
  type PublicationExacte,
  type RunSuivi,
  type SuiviDesRuns
} from './run-worktree-suivi'
import type { FinalizeResult } from './worktree-manager'
import type { WorktreePublicationState } from './worktree-run-state'
import {
  poserLaFusionDuRun,
  type ControleDeLaFusionDuRun,
  type IssueDuControleDeFusion
} from './controle-de-la-fusion-du-run'

/** L'identifiant nul de git : ne vaut l'arbre d'aucune fusion. */
const AUCUN_ARBRE_CONTROLE = '0'.repeat(40)

/**
 * UN RUN ARRÊTÉ PAR LE MUR DE QUOTA N'EST PAS UN RUN REFUSÉ. Sa reprise rouvre CETTE copie
 * (`resumeExisting`) : libérée, elle rendrait « copie durable absente » et la reprise échouerait. Il garde
 * donc sa copie telle quelle, même vide, et ce libellé dit pourquoi elle attend.
 */
export const DETAIL_RUN_SUSPENDU =
  'Run suspendu par le mur de quota : copie conservée pour la reprise.'

interface RappelsDePublication {
  onPrepared?: (publication: PublicationExacte) => void
  onPublished?: (publication: PublicationExacte) => void | Promise<void>
}

/**
 * Combien de fois un conflit né PENDANT l'attente est réglé avant de renoncer. Chaque entrée retentée prend
 * tout ce qui est entré entre-temps ; au-delà, la branche bouge plus vite que le travail.
 */
const REGLEMENTS_DANS_LA_FILE_MAX = 3
/** Rappels de l'agent pour un contrôle d'entrée rouge. Au-delà, le refus est rendu et le travail gardé. */
const CORRECTIONS_DU_ROUGE_MAX = 2

export interface OptionsDeFin extends RappelsDePublication {
  /**
   * `false` : le travail n'est PAS fusionné dans la base et sa copie est CONSERVÉE. C'est le cas d'un run
   * non vert (jugé rouge, annulé, planté) ou dont l'enregistrement est interdit. Défaut : `true`.
   */
  merge?: boolean
  /** Un tournoi conserve sa solution verte : elle attend une décision, sans publication. */
  retainGreen?: boolean
  /** Run SUSPENDU (mur de quota) : rouge, mais pas refusé. Sa copie reste en place, même vide. */
  suspendu?: boolean
  /**
   * Fait régler, hors de la file, un conflit apparu pendant que le travail y attendait son tour. `true` :
   * la copie est réunie à la branche, l'entrée est retentée. Sinon le refus habituel suit.
   */
  reglerLeConflit?: () => Promise<boolean>
  /**
   * Fait corriger un contrôle d'entrée rouge par l'agent qui a écrit le travail. « corrige » : le contrôle
   * est rejoué ; « conflit » : la branche a changé les mêmes lignes, l'entrée retentée le dira. Sinon, refus.
   */
  corrigerLeRouge?: (detail?: string) => Promise<'corrige' | 'conflit' | undefined>
}

export interface RefusDIntegration {
  cause: string
  agentId: string
  files: readonly string[]
  tentative: number
  detail?: string
}

export interface PublicationRecuperee extends PublicationExacte {
  runId: string
  task?: string
  conversationId?: string
  turnId?: string
  causalWatchPaths: readonly string[]
}

type Issue<Outcome extends FinalizeResult['outcome']> = Extract<
  FinalizeResult,
  { outcome: Outcome }
>

function stateFromFinalize(res: FinalizeResult): WorktreeState {
  if (res.outcome === 'conflict') return 'conflict'
  if (res.outcome === 'blocked') return 'blocked'
  if (res.outcome === 'cleanup-pending' || res.outcome === 'published-residue') return 'ready'
  return 'merged'
}

/** Une issue que le temps seul peut débloquer : la reprise automatique la rejoue. */
function estReessayable(res: FinalizeResult): boolean {
  return (
    res.outcome === 'cleanup-pending' ||
    (res.outcome === 'blocked' && res.reason === 'base-in-progress')
  )
}

/** Le travail est dans la base, même si sa copie reste à ranger. */
function estPublie(res: FinalizeResult): boolean {
  return ['merged', 'nothing', 'cleanup-pending', 'published-residue'].includes(res.outcome)
}

/** L'état de publication que le manifeste retient pour cette issue. */
function etatDePublication(res: FinalizeResult): WorktreePublicationState {
  if (res.outcome === 'cleanup-pending') return 'cleanup-pending'
  if (res.outcome === 'published-residue') return 'published'
  if (estPublie(res)) return 'complete'
  return estReessayable(res) ? 'pending' : 'blocked'
}

/** Les bornes exactes de ce qui vient d'entrer dans la base, ou `undefined` si rien ne les établit. */
export function publicationExacte(
  tracked: Pick<RunSuivi, 'publicationBaseSha'>,
  result: FinalizeResult,
  preparee: PublicationExacte | undefined
): PublicationExacte | undefined {
  if (result.outcome === 'merged' && result.baseSha && result.publishedSha) {
    return { baseSha: result.baseSha, agentSha: result.publishedSha }
  }
  if (result.outcome === 'cleanup-pending' || result.outcome === 'published-residue') {
    const baseSha = result.baseSha ?? preparee?.baseSha ?? tracked.publicationBaseSha
    return baseSha ? { baseSha, agentSha: result.publishedSha } : undefined
  }
  return preparee
}

/** Ce que la fusion reçoit du run : sa branche, et sa tâche, qui dit CE QUI a changé dans l'historique. */
export function optionsDeFusion(tracked: Pick<RunSuivi, 'task' | 'baseBranch'>): {
  task?: string
  baseBranch?: string
} {
  return {
    ...(tracked.task ? { task: tracked.task } : {}),
    // Transmise telle quelle : une branche absente vise la branche courante, une branche fausse doit échouer.
    ...(tracked.baseBranch === undefined ? {} : { baseBranch: tracked.baseBranch })
  }
}

/**
 * Un `index.lock` VIDE et ancien, laissé dans la base par une commande git coupée, faisait refuser
 * chaque fusion en `base-in-progress` (« laisse-la se terminer ») jusqu'à l'abandon du travail : aucune
 * commande ne le tient, rien ne le lève seul. Levé ici, à son tour dans la file, quand aucune autre
 * publication de l'app n'écrit dans la base. Les signes d'un verrou orphelin : `verrou-index-orphelin.ts`.
 */
function leverLeVerrouOrphelinDeLaBase(baseRepo: string | undefined): void {
  if (!baseRepo) return
  const leve = leverVerrouIndexOrphelin(join(baseRepo, '.git'))
  if (leve) {
    console.warn(
      `[publication] verrou git orphelin retiré : ${leve.chemin} (laissé le ${leve.date.toISOString()})`
    )
  }
}

export class FinalisationDesRuns {
  private readonly publicationCallbacks = new Map<string, RappelsDePublication>()

  /*
   * LA FILE DES PUBLICATIONS — un seul dépôt de base, une seule opération git à la fois.
   *
   * Les copies sont séparées, mais la publication écrit dans le MÊME dépôt de base, et git n'y tolère
   * qu'une opération d'index à la fois : de trois runs lancés ensemble, deux échouaient sur `index.lock`.
   * Chacune attend donc son tour. Un échec ne bloque pas la file (`then(travail, travail)`), sinon un seul
   * refus figerait toutes les publications suivantes.
   */
  private filePublication: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly suivi: SuiviDesRuns,
    private readonly recensement: RecensementDesTravaux,
    private readonly deps: {
      onRefusIntegration?: (refus: RefusDIntegration) => void
      onRecoveredPublication?: (publication: PublicationRecuperee) => void | Promise<void>
      /** Clôt le point de reprise d'un run dont la copie vient d'être jetée. */
      fermerLePointDeRepriseJete: (runId: string) => void
      /**
       * Typage et tests de l'arbre FUSIONNÉ avec la base actuelle, avant d'y entrer
       * (`controle-de-la-fusion-du-run.ts`). Absent = la fusion entre sans ce contrôle.
       */
      controlerLaFusion?: ControleDeLaFusionDuRun
    }
  ) {}

  /** Les commandes git lourdes vivent dans un Worker : la fin d'un run ne fige pas la fenêtre. */
  async endAsync(runId: string, options: OptionsDeFin = {}): Promise<FinalizeResult | undefined> {
    const tracked = this.commencerLaFin(runId, options)
    if (!tracked) return undefined
    if (!tracked.isMutation) return this.clorSansCopie(tracked)
    if (options.merge === false) {
      tracked.endedAtMs = this.suivi.now()
      // Une mesure impossible REMONTE : lue « aucun fichier », elle ferait ranger une copie pleine.
      tracked.files = await this.mesurer(runId)
      return this.retenir(tracked, options)
    }
    this.suivi.persist(tracked, 'green', 'pending')
    if (await this.suivi.processusActifs(runId)) return this.differer(tracked)
    tracked.endedAtMs = this.suivi.now()
    try {
      tracked.files = await this.mesurer(runId)
      this.suivi.persist(tracked, 'green', 'integrating')
      const publication = this.suivreLaPublication(tracked)
      // Un lot parti en avance n'entre qu'après son prérequis : sa copie est alors reposée sur la branche.
      await avancesDesLots.attendre(tracked.conversationId)
      await this.reposer(tracked)
      const entrer = (): Promise<FinalizeResult> =>
        this.fusionner(runId, { ...optionsDeFusion(tracked), ...publication.rappels })
      const res = await this.entrerEnCorrigeant(entrer, options)
      await this.conclure(tracked, res, publication.preparee())
      this.suivi.emit()
      return res
    } catch (error) {
      return this.enregistrer(tracked, this.issueApresErreur(tracked, error))
    }
  }

  /**
   * AVANT `conclure`, qui range la copie : l'agent y règle un conflit ou un rouge, puis le travail reprend la
   * file. Sans cela, un lot fini repartait en entier pour quelques lignes : deux heures de plus. Chaque cause
   * a son compte : un conflit réglé n'use pas une correction.
   */
  private async entrerEnCorrigeant(
    entrer: () => Promise<FinalizeResult>,
    options: OptionsDeFin
  ): Promise<FinalizeResult> {
    let conflits = 0
    let rouges = 0
    for (;;) {
      const res = await entrer()
      if (res.outcome === 'conflict') {
        if (conflits >= REGLEMENTS_DANS_LA_FILE_MAX || !(await options.reglerLeConflit?.()))
          return res
        conflits += 1
      } else if (res.outcome === 'blocked' && res.reason === 'fusion-rouge') {
        if (rouges >= CORRECTIONS_DU_ROUGE_MAX) return res
        const issue = await options.corrigerLeRouge?.(res.detail)
        if (issue === 'corrige') rouges += 1
        // Compté avec les conflits : une branche qui bouge sans cesse ne doit pas tourner sans fin.
        else if (issue === 'conflit' && conflits < REGLEMENTS_DANS_LA_FILE_MAX) conflits += 1
        else return res
      } else return res
    }
  }

  /**
   * Résolution HUMAINE d'un conflit depuis le Hub : rejoue l'intégration protégée en tranchant les zones
   * en conflit, pour l'agent (`agent` → `theirs`) ou pour le workspace (`mine` → `ours`). Aucune écriture
   * directe dans le workspace : on repasse par `finalize`, donc par la même transaction de publication.
   */
  async resolveConflictAsync(
    runId: string,
    choice: WorktreeConflictResolutionChoice
  ): Promise<WorktreeConflictResolutionResult> {
    const { manager, runs } = this.suivi
    const tracked = runs.get(runId)
    if (!tracked) return { resolved: false, reason: 'invalid-agent' }
    if (tracked.state !== 'conflict' || tracked.publication !== 'blocked') {
      return { resolved: false, reason: 'not-conflict' }
    }
    if (!manager.finalizeAsync) return { resolved: false, reason: 'unsupported' }
    // La copie a été rangée au moment du conflit (`garderLeConflit`) : elle revient pour l'arbitrage.
    await this.suivi.restaurerSiDisparue(tracked)
    this.suivi.persist(
      tracked,
      'green',
      'integrating',
      'Résolution de conflit demandée depuis le Hub.'
    )
    try {
      const res = await this.fusionner(runId, {
        ...optionsDeFusion(tracked),
        conflictStrategy: choice === 'agent' ? 'theirs' : 'ours',
        onIntegrated: (...shas) => this.noterLaFusion(tracked, ...shas)
      })
      await this.applyFinalize(tracked, res)
      this.persistFinalize(tracked, res)
      await this.acknowledgePublication(tracked, res)
      this.suivi.emit()
      return this.issueDeLArbitrage(runId, res)
    } catch (error) {
      const detail = raisonDeLErreur(error)
      await this.enregistrer(tracked, this.refusDeFusion(tracked, detail))
      return { resolved: false, reason: 'blocked', detail }
    }
  }

  /** Jette un travail RETENU vert, sur demande : lui seul, jamais un travail bloqué ou en conflit. */
  async discardHeldAsync(runId: string): Promise<boolean> {
    // Jeter un travail retenu le fait SORTIR du recensement.
    this.recensement.invalider()
    const { manager, runs } = this.suivi
    const tracked = runs.get(runId)
    const jetable = tracked?.verdict === 'green' && tracked.publication === 'held'
    if (!jetable || !manager.discardAsync) return false
    await manager.discardAsync(runId)
    // Après un retrait réussi seulement : un échec laisse le point de reprise ouvert.
    this.deps.fermerLePointDeRepriseJete(runId)
    this.oublierLeRun(runId)
    return true
  }

  /**
   * Libère UNE copie en PRÉSERVANT son travail, sur demande. `discard` supprime sans préserver : pour un
   * ménage à l'initiative de l'utilisateur, ce serait le mauvais outil.
   *
   * LIBÉRER LÈVE LE BLOCAGE : l'activité annonçait sinon « bloqué » pour une copie disparue, qu'aucun geste
   * ne pouvait plus débloquer. Un refus ne clôt rien : la copie est toujours là, son blocage est réel.
   */
  preserverEtLiberer(agentId: string): { outcome: string; branche?: string; detail?: string } {
    const { manager } = this.suivi
    if (!manager.preserverEtLiberer) {
      return { outcome: 'refuse', detail: 'capacite indisponible' }
    }
    const issue = manager.preserverEtLiberer(agentId)
    if (issue.outcome === 'libere' || issue.outcome === 'preserve-et-libere') {
      this.recensement.invalider()
      this.oublierLeRun(agentId)
    }
    return issue
  }

  /**
   * Les rappels à donner à la fusion : ils écrivent au manifeste chaque borne dès qu'elle est connue, pour
   * qu'un arrêt de l'application au milieu laisse de quoi reprendre. `preparee()` rend la dernière vue.
   */
  suivreLaPublication(
    tracked: RunSuivi,
    initiale?: PublicationExacte
  ): {
    preparee: () => PublicationExacte | undefined
    rappels: {
      onPrepared: (agentSha: string, baseSha: string) => void
      onIntegrated: (integratedSha: string, agentSha: string, baseSha: string) => void
    }
  } {
    let preparee = initiale
    return {
      preparee: () => preparee,
      rappels: {
        onPrepared: (agentSha, baseSha) => {
          tracked.publicationAgentSha = agentSha
          tracked.publicationBaseSha = baseSha
          this.suivi.persist(tracked, 'green', 'integrating')
          preparee = { baseSha, agentSha }
          this.publicationCallbacks.get(tracked.runId)?.onPrepared?.(preparee)
        },
        onIntegrated: (integratedSha, agentSha, baseSha) => {
          this.noterLaFusion(tracked, integratedSha, agentSha, baseSha)
          this.suivi.persist(tracked, 'green', 'integrating')
          preparee = { baseSha, agentSha: integratedSha }
        }
      }
    }
  }

  /** Fait attendre son tour à une publication : une seule opération git dans la base à la fois. */
  enFilePublication<T>(travail: () => Promise<T>): Promise<T> {
    const tour = this.filePublication.then(travail, travail)
    this.filePublication = tour.then(
      () => undefined,
      () => undefined
    )
    return tour
  }

  /** Repose sur la branche la copie d'un run parti en avance, une fois son prérequis entré. */
  async reposer(tracked: RunSuivi): Promise<void> {
    const { manager } = this.suivi
    const { baseRepo: repo } = manager
    const copie = manager.pathFor?.(tracked.runId)
    if (!repo || !copie || !tracked.sourceSha || tracked.sourceSha === tracked.baseSha) return
    if (!existsSync(copie)) return
    const tete = await reposerSurLaBranche({ repo, copie, depart: tracked.sourceSha })
    if (!tete) return
    tracked.baseSha = tete
    tracked.sourceSha = tete
    this.suivi.persist(tracked, 'green', 'integrating')
  }

  /**
   * Fusionne la copie d'un run dans la base, à son tour. Aucun autre appel à `finalize` n'est permis.
   * Avec un contrôle de la fusion, contrôle ET entrée tiennent ensemble la file du projet : un autre
   * travail qui entrerait entre les deux ferait refuser la fusion contrôlée et tout rejouer. `finalize`
   * refuse encore d'avancer la base si elle a bougé hors de l'app. Ceux qui attendent ensemble sont contrôlés
   * une seule fois, réunis (`entree-groupee.ts`). Un lot se contrôle d'abord AVANT la file, comme un fil hors
   * plan quand des lots y travaillent (`seJugeAvantLaFile`) : rouge, il ne la prend jamais ; vert et seul à son
   * tour, il entre sans rejouer.
   */
  async fusionner(
    runId: string,
    options: Parameters<CopiesDesRuns['finalize']>[1] = {}
  ): Promise<FinalizeResult> {
    let entrerSeul = (): Promise<FinalizeResult> => this.controlerPuisEntrer(runId, options)
    const { manager } = this.suivi
    const { baseRepo: repo } = manager
    if (!this.deps.controlerLaFusion || !repo) return entrerSeul()
    const cle = cleDuProjet(repo)
    const fil = this.suivi.runs.get(runId)?.conversationId
    let arbreVert: string | undefined
    if (fil && entreesParProjet.seJugeAvantLaFile(cle, fil)) {
      const controle = await this.deps.controlerLaFusion(runId, options.conflictStrategy)
      if (controle.etat === 'bloque' && controle.reason === 'fusion-rouge')
        return this.refusDuControle(runId, controle)
      if (controle.etat === 'vert') {
        arbreVert = controle.arbre
        entrerSeul = async () => {
          const res = await this.ecrireLaFusion(runId, {
            ...options,
            arbreControle: controle.arbre
          })
          return this.estARefaire(res) ? this.controlerPuisEntrer(runId, options) : res
        }
        // Un fil hors plan perdrait son vert dans un groupe, qui rejoue tout ; des lots y gagnent un seul contrôle.
        if (!entreesParProjet.estUnLot(fil)) return entreesParProjet.entrer(cle, { entrerSeul })
      }
    }
    const copie = manager.pathFor?.(runId)
    if (!copie) return entreesParProjet.entrer(cle, { entrerSeul })
    return entreesParProjet.entrer(cle, {
      entrerSeul,
      groupe: {
        repo,
        fil,
        poser: (tete) =>
          poserLaFusionDuRun({
            repo,
            copie,
            runId,
            conflictStrategy: options.conflictStrategy,
            tete
          }),
        entrer: async (arbreControle) => {
          const res = await this.ecrireLaFusion(runId, { ...options, arbreControle })
          return this.estARefaire(res) ? undefined : res
        },
        avertir: (res, detail) => (res.outcome === 'merged' ? { ...res, detail } : res),
        ...(arbreVert ? { arbreVert } : {})
      }
    })
  }

  /** La base ou la copie a bougé depuis le contrôle : la fusion contrôlée n'est plus celle qui entrerait. */
  private estARefaire(res: FinalizeResult): boolean {
    return (
      res.outcome === 'conflict' || (res.outcome === 'blocked' && res.reason === 'base-in-progress')
    )
  }

  private refusDuControle(
    runId: string,
    { reason, files, detail }: Extract<IssueDuControleDeFusion, { etat: 'bloque' }>
  ): FinalizeResult {
    return { outcome: 'blocked', agentId: runId, reason, files, detail }
  }

  private async controlerPuisEntrer(
    runId: string,
    options: Parameters<CopiesDesRuns['finalize']>[1]
  ): Promise<FinalizeResult> {
    const controle = await this.deps.controlerLaFusion?.(runId, options?.conflictStrategy)
    if (controle?.etat === 'bloque') return this.refusDuControle(runId, controle)
    if (controle?.etat === 'vert') options = { ...options, arbreControle: controle.arbre }
    // `finalize` garde le refus et son adresse d'attente. Si les fichiers se libèrent juste avant lui, un
    // arbre qu'aucune fusion ne donne l'empêche d'entrer sans contrôle : refus passager, donc repris.
    if (controle?.etat === 'fichiers-occupes')
      options = { ...options, arbreControle: AUCUN_ARBRE_CONTROLE }
    return this.ecrireLaFusion(runId, options)
  }

  private ecrireLaFusion(
    runId: string,
    options: Parameters<CopiesDesRuns['finalize']>[1]
  ): Promise<FinalizeResult> {
    const { manager } = this.suivi
    return this.enFilePublication(async () => {
      leverLeVerrouOrphelinDeLaBase(manager.baseRepo)
      return manager.finalizeAsync
        ? manager.finalizeAsync(runId, options)
        : manager.finalize(runId, options)
    })
  }

  /** Applique, enregistre, acquitte et livre une issue de fusion. */
  async conclure(
    tracked: RunSuivi,
    res: FinalizeResult,
    preparee: PublicationExacte | undefined
  ): Promise<void> {
    await this.applyFinalize(tracked, res)
    this.persistFinalize(tracked, res)
    await this.acknowledgePublication(tracked, res)
    await this.finishPublicationCallbacks(tracked, res, preparee)
  }

  /**
   * Au redémarrage, rejoue la livraison d'une publication déjà complète dont personne n'a été prévenu.
   * Sans acquittement, elle reste rejouable au démarrage suivant.
   */
  finishRecoveredCompletedPublication(tracked: RunSuivi): void {
    if (
      tracked.causalPublicationDeliveredAtMs !== undefined ||
      !tracked.publicationBaseSha ||
      !tracked.publishedSha ||
      !this.deps.onRecoveredPublication
    )
      return
    const acquitter = (): void => {
      tracked.causalPublicationDeliveredAtMs = this.suivi.now()
      this.suivi.persist(tracked, 'green', 'complete', tracked.detail)
      this.suivi.emit()
    }
    try {
      const livraison = this.deps.onRecoveredPublication(
        this.publicationRecuperee(tracked, {
          baseSha: tracked.publicationBaseSha,
          agentSha: tracked.publishedSha
        })
      )
      if (livraison && typeof livraison.then === 'function') {
        void livraison.then(acquitter).catch(() => undefined)
      } else {
        acquitter()
      }
    } catch {
      // L'absence d'acquittement garde la publication rejouable au prochain démarrage.
    }
  }

  /** Les fichiers de la copie, mesurés maintenant ; une erreur remonte. */
  private async mesurer(runId: string): Promise<RunSuivi['files']> {
    const { manager } = this.suivi
    return fichiersModifies(
      manager.changedFilesAsync
        ? await manager.changedFilesAsync(runId)
        : manager.changedFiles(runId)
    )
  }

  private commencerLaFin(runId: string, options: OptionsDeFin): RunSuivi | undefined {
    const tracked = this.suivi.runs.get(runId)
    if (!tracked) return undefined
    // TOUTE fin de run change le recensement : un travail retenu y entre, un travail fusionné en sort.
    this.recensement.invalider()
    if (options.merge === false) this.publicationCallbacks.delete(runId)
    else if (options.onPrepared || options.onPublished) {
      this.publicationCallbacks.set(runId, options)
    }
    return tracked
  }

  /** Un run qui ne modifie rien n'a pas de copie : ni travail à publier, ni disque à ranger. */
  private clorSansCopie(tracked: RunSuivi): undefined {
    this.publicationCallbacks.delete(tracked.runId)
    tracked.files = []
    tracked.endedAtMs = this.suivi.now()
    tracked.state = 'merged'
    this.suivi.emit()
    return undefined
  }

  /** Termine un run SANS publier. `tracked.files` porte déjà la mesure de sa copie. */
  private async retenir(tracked: RunSuivi, options: OptionsDeFin): Promise<undefined> {
    // 'ready' = terminé, isolé, en attente d'une décision humaine : ni fusionné, ni perdu.
    tracked.state = 'ready'
    if (options.retainGreen) {
      this.suivi.persist(
        tracked,
        'green',
        'held',
        'Solution conservée par un tournoi ; aucune publication automatique.'
      )
    } else if (options.suspendu) {
      this.suivi.persist(tracked, 'red', 'not-requested', DETAIL_RUN_SUSPENDU)
    } else {
      this.suivi.persist(tracked, 'red', 'not-requested')
      await this.trierLeTravailRefuse(tracked)
    }
    // ON RÉINVALIDE À LA SORTIE : `get_state` lit le recensement à chaque tour d'agent, et une lecture
    // tombée pendant la mesure de la copie l'aurait regelé sur l'état d'AVANT la fin du run.
    this.recensement.invalider()
    this.suivi.emit()
    return undefined
  }

  /**
   * UN RUN QUI FINIT ROUGE SE TRIE LUI-MÊME, À CHAUD — sinon la file des travaux à trier se remplit plus
   * vite qu'on ne la vide.
   *
   * Copie vide : il n'y a aucune décision à prendre au sujet de rien, elle est rangée. `preserverEtLiberer`
   * distingue lui-même les deux cas, donc une erreur d'appréciation ici ne peut pas perdre de travail.
   *
   * Copie pleine : le contrat de clôture a déjà REFUSÉ ce travail. `marquerTravailTrie` pose une annotation
   * à côté de l'empreinte jugée ; copie et branche de secours restent intactes, et un travail qui REPREND
   * ressort de lui-même.
   */
  private async trierLeTravailRefuse(tracked: RunSuivi): Promise<void> {
    if (tracked.files.length === 0) await this.suivi.libererLaCopieAsync(tracked.runId)
    else this.suivi.manager.marquerTravailTrie?.(tracked.runId)
  }

  /**
   * ON NOMME L'ATTENTE (`FinalizeResult.deferred`) : rendre `undefined` se lisait « rien à publier », et
   * l'orchestrateur en tirait un rouge sans cause, alors que la reprise publie ensuite normalement.
   */
  private differer(tracked: RunSuivi): FinalizeResult {
    tracked.state = 'working'
    this.suivi.waitingForProcess.add(tracked.runId)
    this.suivi.emit()
    this.suivi.scheduleRecoveryRetry()
    return {
      outcome: 'deferred',
      agentId: tracked.runId,
      files: tracked.files.map((file) => file.path),
      reason: 'processes-still-running',
      detail:
        'des processus tournent encore dans la copie isolée ; la publication est reprise ' +
        'automatiquement dès leur fin'
    }
  }

  /** Applique et enregistre une issue qui n'a rien à livrer, puis la rend. */
  private async enregistrer(tracked: RunSuivi, issue: FinalizeResult): Promise<FinalizeResult> {
    await this.applyFinalize(tracked, issue)
    this.persistFinalize(tracked, issue)
    this.suivi.emit()
    return issue
  }

  /**
   * UNE INTERRUPTION APRÈS LA FUSION N'EST PAS UNE FUSION ÉCHOUÉE. `finalize` est une SÉQUENCE : commit,
   * fusion, crochets, puis rangement du dossier. Une coupure pendant le rangement faisait annoncer un refus
   * que le dépôt contredisait. On ne devine pas : on lit le SHA que `onIntegrated` a écrit. Sans lui,
   * aucune fusion n'a été annoncée et le refus reste entier.
   */
  private issueApresErreur(tracked: RunSuivi, error: unknown): FinalizeResult {
    const detail = raisonDeLErreur(error)
    if (!tracked.publishedSha) return this.refusDeFusion(tracked, detail)
    return {
      outcome: 'merged',
      agentId: tracked.runId,
      files: tracked.files.map((file) => file.path),
      committed: true,
      publishedSha: tracked.publishedSha,
      ...(tracked.publicationAgentSha ? { agentSha: tracked.publicationAgentSha } : {}),
      ...(tracked.publicationBaseSha ? { baseSha: tracked.publicationBaseSha } : {}),
      detail: `Fusion publiée, puis rangement interrompu : ${detail}`
    } as FinalizeResult
  }

  private refusDeFusion(tracked: RunSuivi, detail: string): FinalizeResult {
    return {
      outcome: 'blocked',
      agentId: tracked.runId,
      files: tracked.files.map((file) => file.path),
      // LE MOTIF SE LIT DANS CE QUE GIT A DIT : un verrou tenu par une publication concurrente n'est pas
      // une fusion refusée, et le conseil « republie à la main » n'y peut rien.
      reason: motifDeBlocagePublication(detail),
      detail
    }
  }

  private issueDeLArbitrage(runId: string, res: FinalizeResult): WorktreeConflictResolutionResult {
    if (res.outcome === 'merged' || res.outcome === 'nothing') {
      return { resolved: true, agentId: runId, outcome: res.outcome }
    }
    if (res.outcome === 'conflict') return { resolved: false, reason: 'still-conflicting' }
    return {
      resolved: false,
      reason: 'blocked',
      ...(res.outcome === 'blocked' && res.detail ? { detail: res.detail } : {})
    }
  }

  private oublierLeRun(runId: string): void {
    this.suivi.runs.delete(runId)
    this.suivi.stateStore?.remove(runId)
    this.suivi.emit()
  }

  private noterLaFusion(
    tracked: RunSuivi,
    integratedSha: string,
    agentSha: string,
    baseSha: string
  ): void {
    tracked.publishedSha = integratedSha
    tracked.publicationAgentSha = agentSha
    tracked.publicationBaseSha = baseSha
  }

  /**
   * LE MOTIF SE LIT DANS CE QUE GIT A DIT — POINT DE PASSAGE UNIQUE. Le gestionnaire de copies rend
   * `merge-failed` depuis une vingtaine d'endroits, dont plusieurs portent la sortie brute de git. Les
   * requalifier un par un laisserait le vingt-et-unième mentir : ici passent TOUS les refus.
   */
  private requalifierVerrouTenu(res: FinalizeResult): void {
    if (res.outcome !== 'blocked' || res.reason !== 'merge-failed') return
    if (estVerrouGitTenu(res.detail)) res.reason = 'base-in-progress'
  }

  /** Le point de passage que TOUS les chemins de fin traversent : recensement, comptage des refus, état. */
  private async applyFinalize(tracked: RunSuivi, res: FinalizeResult): Promise<void> {
    this.requalifierVerrouTenu(res)
    this.recensement.invalider()
    this.compterLeRefus(tracked, res)
    tracked.state = stateFromFinalize(res)
    tracked.attentionReason = undefined
    if (!estReessayable(res)) {
      this.suivi.waitingForRetry.delete(tracked.runId)
      this.suivi.retryCounts.delete(tracked.runId)
    }
    if (res.outcome === 'conflict') await this.garderLeConflit(tracked, res)
    if (res.outcome === 'merged' && res.publishedSha) tracked.publishedSha = res.publishedSha
    if (res.outcome === 'cleanup-pending') {
      this.noterLaCopieRestante(tracked, res, res.worktreeAvailable ?? true)
      // Essais épuisés d'emblée quand aucun ne peut aboutir : le compte enregistré au plafond empêche aussi
      // le démarrage suivant de relancer le rangement.
      this.compterLEssai(tracked, refusDefinitif(res.detail))
    }
    if (res.outcome === 'published-residue') {
      this.noterLaCopieRestante(tracked, res, true)
      tracked.attentionReason = 'post-publish-change'
    }
    if (res.outcome === 'blocked') this.noterLeBlocage(tracked, res)
  }

  /** Compte un refus, une fois par tentative. Le traçage ne casse jamais l'action tracée. */
  private compterLeRefus(tracked: RunSuivi, res: FinalizeResult): void {
    if (res.outcome !== 'blocked' && res.outcome !== 'conflict') return
    try {
      this.deps.onRefusIntegration?.({
        cause: res.outcome === 'conflict' ? 'conflict' : res.reason,
        agentId: tracked.runId,
        files: res.files,
        tentative: (this.suivi.retryCounts.get(tracked.runId) ?? 0) + 1,
        ...(res.outcome === 'blocked' && res.detail ? { detail: res.detail } : {})
      })
    } catch {
      /* un puits d'observation défaillant ne fait pas échouer une publication */
    }
  }

  /**
   * LIBÉRER LE DISQUE SANS PERDRE LE TRAVAIL : de trois conversations sur la même chose, deux partent en
   * conflit, et leurs copies restaient sur le disque. Le travail part d'abord sur `autowin/recovery/<id>`,
   * et l'arbitrage restaure la copie au moment où il en a besoin (`resolveConflictAsync`).
   */
  private async garderLeConflit(tracked: RunSuivi, res: Issue<'conflict'>): Promise<void> {
    tracked.conflictFile = res.files[0]
    tracked.conflictBaseSha = res.baseSha
    tracked.conflictAgentSha = res.agentSha
    tracked.files = fichiersModifies(res.files)
    await this.suivi.libererLaCopieAsync(tracked.runId)
  }

  /** Le travail est publié ; sa copie, elle, est encore là. */
  private noterLaCopieRestante(
    tracked: RunSuivi,
    res: Issue<'cleanup-pending'> | Issue<'published-residue'>,
    worktreeAvailable: boolean
  ): void {
    tracked.publishedSha = res.publishedSha
    tracked.publicationAgentSha = res.agentSha ?? tracked.publicationAgentSha ?? res.publishedSha
    tracked.worktreeAvailable = worktreeAvailable
    tracked.files = fichiersModifies(res.files)
  }

  private noterLeBlocage(tracked: RunSuivi, res: Issue<'blocked'>): void {
    tracked.attentionReason = res.reason
    if (res.reason === 'base-in-progress') this.compterLEssai(tracked)
    else if (!res.preserveAgentFiles) tracked.files = fichiersModifies(res.files)
  }

  /** Un essai de plus : le run attend le suivant, ou dit que son budget est dépensé. */
  private compterLEssai(tracked: RunSuivi, epuiseDEmblee = false): void {
    const { retryCounts, waitingForRetry } = this.suivi
    const essais = epuiseDEmblee ? ESSAIS_MAX : (retryCounts.get(tracked.runId) ?? 0) + 1
    retryCounts.set(tracked.runId, essais)
    if (essais < ESSAIS_MAX) {
      waitingForRetry.add(tracked.runId)
      this.suivi.scheduleRecoveryRetry()
    } else {
      waitingForRetry.delete(tracked.runId)
      tracked.attentionReason = 'retry-exhausted'
    }
  }

  private persistFinalize(tracked: RunSuivi, result: FinalizeResult): void {
    const aExpliquer =
      result.outcome === 'blocked' ||
      result.outcome === 'merged' ||
      result.outcome === 'cleanup-pending' ||
      result.outcome === 'published-residue'
    this.suivi.persist(
      tracked,
      'green',
      etatDePublication(result),
      aExpliquer ? result.detail : undefined
    )
  }

  private publicationShaToAcknowledge(
    tracked: RunSuivi,
    result: FinalizeResult
  ): string | undefined {
    const publie =
      result.outcome === 'merged' ||
      result.outcome === 'cleanup-pending' ||
      result.outcome === 'published-residue'
    return publie ? (result.publishedSha ?? tracked.publishedSha) : undefined
  }

  private async acknowledgePublication(tracked: RunSuivi, result: FinalizeResult): Promise<void> {
    const { manager } = this.suivi
    const publishedSha = this.publicationShaToAcknowledge(tracked, result)
    if (!publishedSha) return
    try {
      if (manager.acknowledgePublicationAsync)
        await manager.acknowledgePublicationAsync(tracked.runId, publishedSha)
      else manager.acknowledgePublication?.(tracked.runId, publishedSha)
    } catch {
      // L'ancre restante est sûre et sera acquittée lors d'une reprise ultérieure.
    }
  }

  /** Prévient l'appelant du run, ou l'application s'il n'existe plus, puis acquitte au manifeste. */
  private async finishPublicationCallbacks(
    tracked: RunSuivi,
    result: FinalizeResult,
    preparee: PublicationExacte | undefined
  ): Promise<void> {
    const exacte = estPublie(result) ? publicationExacte(tracked, result, preparee) : undefined
    if (exacte && tracked.causalPublicationDeliveredAtMs === undefined) {
      const onPublished = this.publicationCallbacks.get(tracked.runId)?.onPublished
      const { onRecoveredPublication } = this.deps
      if (!onPublished && !onRecoveredPublication) return
      try {
        if (onPublished) await onPublished(exacte)
        else await onRecoveredPublication?.(this.publicationRecuperee(tracked, exacte))
      } catch {
        // Le manifeste reste non acquitté : le prochain démarrage rejouera la publication.
        return
      }
      tracked.causalPublicationDeliveredAtMs = this.suivi.now()
      this.persistFinalize(tracked, result)
    }
    // Une issue publiée ou définitive n'a plus rien à livrer ; une attente garde ses rappels pour la suite.
    if (estPublie(result) || !estReessayable(result)) {
      this.publicationCallbacks.delete(tracked.runId)
    }
  }

  private publicationRecuperee(tracked: RunSuivi, exacte: PublicationExacte): PublicationRecuperee {
    return {
      runId: tracked.runId,
      ...(tracked.task ? { task: tracked.task } : {}),
      conversationId: tracked.conversationId,
      turnId: tracked.turnId,
      causalWatchPaths: tracked.causalWatchPaths ?? [],
      ...exacte
    }
  }
}
