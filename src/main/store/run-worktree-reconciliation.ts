/**
 * LA RÉCONCILIATION AU DÉMARRAGE — git et les manifestes durables disent ce qui existe ; on rebâtit le
 * suivi de chaque copie d'après eux. Une copie intégrable est confiée à la récupération, un conflit reste
 * intact et redevient visible, un manifeste qui a fini son office se referme.
 *
 * Rien ici n'efface une copie ni une branche : le balayage qui le fait vit dans le gestionnaire, avec ses
 * propres gardes. Ce module lui dit seulement quelles copies un run reprenable protège.
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { motifDeBlocagePublication } from '../../shared/blocage-git-verrou'
import type { WorktreeState } from '../../shared/worktree-activity-model'
import type { FinalisationDesRuns } from './run-worktree-finalisation'
import type { RecuperationDesRuns } from './run-worktree-recuperation'
import {
  fichiersModifies,
  reprisesEpuisees,
  suiviRecupere,
  type CopiesDesRuns,
  type RunSuivi,
  type SuiviDesRuns
} from './run-worktree-suivi'
import type { WorktreeRunContext } from './worktree-manager'
import type { WorktreeRecoveryInventory } from './worktree-operation-protocol'
import type { WorktreeRunRecord } from './worktree-run-state'

const SANS_MANIFESTE = 'Copie récupérée sans manifeste durable.'

/** Les publications qu'un verdict vert autorise à reprendre sans rien redemander. */
const PUBLICATIONS_A_REPRENDRE: ReadonlySet<string> = new Set([
  'pending',
  'integrating',
  'published',
  'cleanup-pending'
])

/**
 * Celles dont le manifeste porte encore une information vivante, même si la copie a disparu du disque : un
 * `complete` non acquitté est l'adresse de rejeu d'une livraison perdue, un `held` attend une décision.
 */
const ETATS_ENCORE_RECUPERABLES: ReadonlySet<string> = new Set([
  ...PUBLICATIONS_A_REPRENDRE,
  'complete',
  'held'
])

type Residus = ReturnType<NonNullable<CopiesDesRuns['reconcileResidues']>>
type References = ReadonlyMap<string, boolean | undefined>
type Manifestes = Map<string, WorktreeRunRecord>

/** Une copie telle qu'elle est trouvée au démarrage : son manifeste, et ce que git en dit. */
interface CopieConstatee {
  runId: string
  record?: WorktreeRunRecord
  /** Ce que git décrit de la copie. Sans inventaire, demandé seulement s'il n'y a pas de manifeste. */
  contexte?: WorktreeRunContext
  processusActif: boolean
  /** Le gestionnaire connaît encore cette copie, par son dossier ou par sa branche de secours. */
  connue: boolean
  fichiers: () => RunSuivi['files']
}

/**
 * L'état affiché d'un run que rien ne reprend. Le verdict compte autant que la publication : un run coupé
 * par un arrêt de l'application (`interrupted` + `blocked`) n'est pas « bloqué », rien n'a été refusé.
 */
export function etatDuManifeste(record: WorktreeRunRecord | undefined): WorktreeState {
  if (!record) return 'blocked'
  if (record.publication === 'complete') return 'merged'
  const bloquee = record.publication === 'blocked'
  if (bloquee && record.conflictBaseSha && record.conflictAgentSha) return 'conflict'
  if (record.verdict === 'interrupted' || record.verdict === 'running') return 'interrupted'
  return bloquee ? 'blocked' : 'ready'
}

/**
 * Pourquoi ce run demande un regard. Un motif jamais enregistré est RELU dans le message conservé, qui porte
 * la cause exacte : un verrou tenu par une publication concurrente n'est pas une fusion refusée. Un run
 * interrompu n'a subi AUCUNE fusion : on ne lui en invente pas le refus.
 */
export function motifDuManifeste(
  record: WorktreeRunRecord | undefined
): RunSuivi['attentionReason'] {
  if (!record) return 'merge-failed'
  const interrompu = record.verdict === 'interrupted' || record.verdict === 'running'
  return (
    (record.attentionReason as RunSuivi['attentionReason']) ??
    (record.publication === 'blocked' && !interrompu
      ? motifDeBlocagePublication(record.detail)
      : undefined)
  )
}

export class ReconciliationDesCopies {
  private readonly manager: CopiesDesRuns

  constructor(
    private readonly suivi: SuiviDesRuns,
    private readonly finalisation: FinalisationDesRuns,
    private readonly recuperation: RecuperationDesRuns,
    private readonly deps: {
      /** Runs dont le point de reprise existe encore : leur copie ne part pas au balayage. */
      pointsDeRepriseVivants: () => ReadonlySet<string>
      /** Les mêmes, lus sans tenir la fenêtre : pour le balayage périodique, qui peut attendre. */
      pointsDeRepriseVivantsHorsFil: () => Promise<ReadonlySet<string>>
      onAbandon?: (info: { runId: string; tache?: string; raison?: string }) => void
    }
  ) {
    this.manager = suivi.manager
  }

  /**
   * Choisit la voie qui ne fige pas la fenêtre.
   *
   * `attendre` : réconcilier énumère les copies git en synchrone, et l'application naît au premier niveau du
   * module principal ; fait tout de suite, ce travail repoussait la première fenêtre de vingt-quatre
   * secondes. On attend un ÉVÉNEMENT, pas un délai : un délai a seulement DÉPLACÉ le blocage. Sans lui, la
   * voie synchrone est un contrat lu par des tests qui construisent, puis lisent l'état réconcilié. Les
   * publications à reprendre, elles, attendent toujours leur tour dans la file.
   *
   * Un échec est ENREGISTRÉ, jamais avalé : git peut jeter quand son dossier a disparu.
   */
  demarrer(attendre?: Promise<unknown>): void {
    if (this.manager.operationsAreIsolated?.() && this.manager.recoveryInventoryAsync) {
      // La garde part AVEC la requête : cet inventaire tourne dans le Worker, qui ne voit pas ce fil. Elle se
      // lit hors du fil : ce chemin part au premier niveau du module principal, et la lecture synchrone des
      // points de reprise (56 fichiers, 2,0 s le 25/12/2026) retenait la première fenêtre.
      const inventaire = this.manager.recoveryInventoryAsync.bind(this.manager)
      void this.alignerLesCopiesProtegeesHorsFil()
        .then(inventaire)
        .then(async (inventory) => {
          const references = await this.referencesDesManifestes()
          // Relue après l'inventaire, toujours hors du fil : un run a pu naître pendant l'attente.
          await this.alignerLesCopiesProtegeesHorsFil()
          this.reconcileExisting(inventory, undefined, references)
        })
        .catch((error) => this.suivi.recordRecoveryFailure(error))
    } else if (attendre) {
      // Un rejet de la garde dégrade vers « tout de suite », jamais vers « jamais ».
      void attendre
        .then(
          () => this.reconcileExistingAsync(),
          () => this.reconcileExistingAsync()
        )
        .catch((error) => this.suivi.recordRecoveryFailure(error))
    } else {
      this.alignerLesCopiesProtegees()
      this.reconcileExisting()
    }
  }

  /**
   * Le balayage des copies abandonnées, appelable HORS du démarrage : une copie abandonnée le matin
   * n'attend plus le prochain lancement. Aucune garde n'est assouplie : âge minimal et processus vivants
   * sont vérifiés par le balayage lui-même.
   *
   * Les erreurs sont rendues comme « rien balayé » : c'est du ramassage opportuniste, et un rejet dans un
   * minuteur deviendrait un rejet non capturé à chaque tour d'horloge.
   */
  async balayerLesCopiesAbandonnees(): Promise<string[]> {
    try {
      // Points de reprise illisibles : rien n'est balayé.
      this.manager.copiesProtegees = await this.deps.pointsDeRepriseVivantsHorsFil()
      return (await this.manager.sweepAbandonedAgentCopiesAsync?.()) ?? []
    } catch {
      return []
    }
  }

  /**
   * Pousse au gestionnaire les runs dont le point de reprise vit encore, avant tout balayage : c'est la
   * garde qui empêche de retirer la copie d'un run reprenable. Relu à chaque fois, car un point de reprise
   * naît ou meurt entre deux démarrages.
   */
  private alignerLesCopiesProtegees(): void {
    this.manager.copiesProtegees = this.deps.pointsDeRepriseVivants()
  }

  /** `alignerLesCopiesProtegees` sans tenir la fenêtre. */
  private async alignerLesCopiesProtegeesHorsFil(): Promise<void> {
    this.manager.copiesProtegees = await this.deps.pointsDeRepriseVivantsHorsFil()
  }

  /** La réconciliation avec son étape coûteuse, le balayage des copies abandonnées, hors du fil principal. */
  private async reconcileExistingAsync(): Promise<void> {
    this.alignerLesCopiesProtegees()
    // Les coquilles vides d'abord : un `git status` lancé dans l'une d'elles rapporte l'état du dépôt PARENT.
    try {
      this.manager.balayerLesCoquilles?.()
    } catch {
      /* Ménage opportuniste : ne jamais empêcher un démarrage pour un dossier vide. */
    }
    const residues = this.manager.reconcileResiduesAsync
      ? await this.manager.reconcileResiduesAsync()
      : this.manager.reconcileResidues?.()
    const references = await this.referencesDesManifestes()
    // Relue après le recensement : un run a pu naître pendant l'attente. Cette voie part après l'affichage.
    this.alignerLesCopiesProtegees()
    this.reconcileExisting(undefined, residues, references)
  }

  /** La garde des copies est alignée par l'appelant, qui choisit de la lire dans le fil ou hors du fil. */
  private reconcileExisting(
    inventory?: WorktreeRecoveryInventory,
    residuesPrecalcules?: Residus,
    referencesPrecalculees?: References
  ): void {
    // `??` et non `||` : des résidus déjà calculés mais VIDES ne doivent pas relancer le balayage.
    const residues =
      inventory?.residues ?? residuesPrecalcules ?? this.manager.reconcileResidues?.()
    const records: Manifestes = new Map(
      (this.suivi.stateStore?.list() ?? []).map((record) => [record.runId, record])
    )
    this.oublierLesCopiesBalayees(residues?.swept, records)
    this.refermerLesManifestesAccomplis(records)
    this.abandonnerLesRunsABoutDeReprises(records)
    const managerIds = new Set(
      inventory?.agents.map((agent) => agent.agentId) ?? this.manager.listAgentIds()
    )
    this.oublierLesEtatsSansCopie(records, managerIds, referencesPrecalculees)
    // Un run déjà suivi est né pendant l'attente du démarrage : il finit de lui-même. Le reprendre
    // fusionnerait sa copie une seconde fois.
    const nesIci = new Set(this.suivi.runs.keys())
    for (const runId of new Set([...managerIds, ...records.keys()])) {
      if (nesIci.has(runId)) continue
      const copie = this.constater(runId, records.get(runId), managerIds.has(runId), inventory)
      this.reprendreLeSuivi(copie)
    }
    this.montrerLesResidus(residues?.blocked ?? [])
    this.suivi.emit()
    this.suivi.scheduleRecoveryRetry()
  }

  private constater(
    runId: string,
    record: WorktreeRunRecord | undefined,
    connue: boolean,
    inventory: WorktreeRecoveryInventory | undefined
  ): CopieConstatee {
    if (inventory) {
      const agent = inventory.agents.find((candidat) => candidat.agentId === runId)
      return {
        runId,
        record,
        connue,
        contexte: agent?.context,
        processusActif: agent?.active ?? false,
        fichiers: () => fichiersModifies(agent?.changedFiles ?? [])
      }
    }
    return {
      runId,
      record,
      connue,
      contexte: record ? undefined : this.decrireSiPossible(runId),
      processusActif: this.manager.hasActiveProcesses(runId),
      fichiers: () => this.suivi.changedFiles(runId)
    }
  }

  /** La base d'une copie déjà sur disque est son point de départ, pas la pointe du jour. */
  private decrireSiPossible(runId: string): WorktreeRunContext | undefined {
    try {
      return this.manager.decrireCopieExistante
        ? this.manager.decrireCopieExistante(runId)
        : this.manager.describe(runId)
    } catch {
      return undefined
    }
  }

  private reprendreLeSuivi(copie: CopieConstatee): void {
    const { runId, record } = copie
    if (record?.retryCount) this.suivi.retryCounts.set(runId, record.retryCount)
    if (copie.processusActif) this.attendreLeProcessus(copie)
    else if (!this.estAPublier(copie)) this.montrerLEtat(copie)
    else {
      void this.recuperation
        .finalizeRecoveredAsync(runId)
        .catch((error) => this.suivi.recordRecoveryFailure(error))
        .finally(() => {
          this.suivi.emit()
          this.suivi.scheduleRecoveryRetry()
        })
    }
  }

  /** Seul un verdict VERT durable autorise une publication sans nouvelle décision. */
  private estAPublier({ record, connue }: CopieConstatee): boolean {
    if (record?.verdict !== 'green' || reprisesEpuisees(record)) return false
    return (
      PUBLICATIONS_A_REPRENDRE.has(record.publication) ||
      (record.publication === 'complete' && connue)
    )
  }

  private attendreLeProcessus({ runId, record, contexte, fichiers }: CopieConstatee): void {
    const tracked = suiviRecupere(runId, record, {
      maintenant: this.suivi.now(),
      files: fichiers(),
      contexte
    })
    this.suivi.runs.set(runId, tracked)
    if (!record && contexte) {
      this.suivi.persist(tracked, 'unknown', 'blocked', SANS_MANIFESTE)
    }
    this.suivi.waitingForProcess.add(runId)
  }

  private montrerLEtat({ runId, record, contexte, fichiers }: CopieConstatee): void {
    const maintenant = this.suivi.now()
    const tracked: RunSuivi = {
      ...suiviRecupere(runId, record, {
        maintenant,
        // `?.` sur `files` AUSSI : un manifeste ancien ou tronqué ne doit pas faire échouer tout l'inventaire.
        files: record?.files?.length ? record.files : fichiers(),
        contexte
      }),
      endedAtMs: record?.updatedAtMs ?? maintenant,
      state: etatDuManifeste(record),
      attentionReason: motifDuManifeste(record),
      conflictFile: record?.conflictFile,
      verdict: record?.verdict ?? 'unknown',
      publication: record?.publication ?? 'blocked',
      detail: record ? record.detail : SANS_MANIFESTE
    }
    this.suivi.runs.set(runId, tracked)
    if (!record && contexte) this.suivi.persist(tracked, 'unknown', 'blocked', tracked.detail)
    if (record?.verdict === 'running') this.suivi.persist(tracked, 'interrupted', 'blocked')
    if (record?.verdict === 'green' && record.publication === 'complete') {
      this.finalisation.finishRecoveredCompletedPublication(tracked)
    }
  }

  /** Les dossiers que le gestionnaire n'a pas su rattacher à un run : montrés, jamais touchés. */
  private montrerLesResidus(bloques: Residus['blocked']): void {
    for (const [index, residue] of bloques.entries()) {
      const timestamp = this.suivi.now()
      this.suivi.runs.set(`residue-${index}`, {
        runId: `residue-${index}`,
        agentName: 'Copie à vérifier',
        isMutation: true,
        startedAtMs: timestamp,
        endedAtMs: timestamp,
        state: 'blocked',
        files: [],
        worktreePath: residue.path,
        attentionReason: 'merge-failed',
        verdict: 'unknown',
        publication: 'blocked',
        recovered: true,
        detail: residue.detail
      })
    }
  }

  /**
   * Interroge git AVANT `reconcileExisting`, qui reste synchrone : son `rev-list` a figé la fenêtre deux
   * minutes. `undefined` = pas de voie asynchrone, l'appelant garde la synchrone. Une lecture ratée rend une
   * table VIDE : sans réponse, aucun manifeste n'est retiré.
   */
  private async referencesDesManifestes(): Promise<References | undefined> {
    if (!this.manager.commitsDejaReferencesAsync) return undefined
    const commits = commitsCites(this.suivi.stateStore?.list() ?? [])
    try {
      return await this.manager.commitsDejaReferencesAsync(commits)
    } catch {
      return new Map()
    }
  }

  /**
   * REFERMER CE QUI A FINI SON OFFICE, sinon un badge d'attention se noie parmi des centaines de fiches.
   *
   * Au REDÉMARRAGE seulement : pendant la session, le manifeste `complete` permet de rejouer la livraison si
   * l'application meurt entre la fusion git et son acquittement. Deux gardes, ni âge ni quota : la
   * publication est ACQUITTÉE, et aucun processus ne tient la copie.
   */
  private refermerLesManifestesAccomplis(records: Manifestes): void {
    for (const [runId, record] of [...records]) {
      if (record.publication !== 'complete') continue
      if (record.causalPublicationDeliveredAtMs === undefined) continue
      if (this.manager.hasActiveProcesses?.(runId)) continue
      this.oublier(runId, records)
    }
  }

  /**
   * DONNER UNE FIN AUX RUNS QUE PLUS PERSONNE NE REPRENDRA, et prévenir : sans cela, un travail fini meurt
   * en silence. Le marqueur vit À CÔTÉ de `publication`, jamais à sa place : `retryRunAsync` lit ce champ pour la
   * reprise MANUELLE, et nommer une fin ne doit pas la confisquer. Une seule annonce : le marqueur est
   * durable, et le passage suivant le saute.
   */
  private abandonnerLesRunsABoutDeReprises(records: Manifestes): void {
    for (const [runId, record] of [...records]) {
      if (record.abandoned || !reprisesEpuisees(record)) continue
      if (this.manager.hasActiveProcesses?.(runId)) continue
      const abandonne: WorktreeRunRecord = { ...record, abandoned: true }
      this.suivi.stateStore?.save(abandonne)
      this.deps.onAbandon?.({ runId, tache: record.task, raison: record.attentionReason })
      records.set(runId, abandonne)
    }
  }

  /**
   * QUAND LE BALAYAGE EMPORTE UNE COPIE, SON MANIFESTE PART AVEC ELLE. Les conditions du balayage sont déjà
   * les gardes de sûreté : aucun processus vivant, arbre vide, travail contenu dans une référence.
   */
  private oublierLesCopiesBalayees(
    swept: readonly string[] | undefined,
    records: Manifestes
  ): void {
    for (const balayee of swept ?? []) {
      const nom = basename(balayee)
      const runId = nom.startsWith('agent__') ? nom.slice('agent__'.length) : nom
      if (records.has(runId)) this.oublier(runId, records)
    }
  }

  /**
   * UN MANIFESTE DONT LA COPIE A DISPARU NE SURVIT PLUS TOUT SEUL — mais « disparue » ne suffit jamais.
   *
   * Il faut DEUX signaux indépendants (le gestionnaire ne connaît plus ce run ET le dossier manque : un
   * disque lent peut mentir une fois), aucun processus, un état qu'AUCUNE reprise ne lira, et un commit cité
   * déjà retenu par une référence du dépôt. Quand git ne répond pas, on s'abstient : l'ignorance n'est pas
   * une réponse négative.
   */
  private oublierLesEtatsSansCopie(
    records: Manifestes,
    managerIds: ReadonlySet<string>,
    referencesPrecalculees?: References
  ): void {
    if (!this.suivi.stateStore) return
    // UNE SEULE interrogation git pour tous les manifestes : une par manifeste figeait le démarrage.
    const references =
      referencesPrecalculees ??
      this.manager.commitsDejaReferences?.(commitsCites([...records.values()]))
    for (const [runId, record] of [...records]) {
      if (managerIds.has(runId)) continue
      if (!record.worktreePath || existsSync(record.worktreePath)) continue
      if (this.manager.hasActiveProcesses?.(runId)) continue
      if (ETATS_ENCORE_RECUPERABLES.has(record.publication)) continue
      if (!this.estDansLHistorique(record, references)) continue
      this.oublier(runId, records)
    }
  }

  /** Un manifeste qui ne cite aucun commit n'est l'adresse de rien : il n'y a rien à perdre. */
  private estDansLHistorique(record: WorktreeRunRecord, references?: References): boolean {
    const commit = commitCite(record)
    if (!commit) return true
    const deja = references ? references.get(commit) : this.manager.commitDejaReference?.(commit)
    return deja === true
  }

  private oublier(runId: string, records: Manifestes): void {
    this.suivi.stateStore?.remove(runId)
    records.delete(runId)
  }
}

function commitCite(record: WorktreeRunRecord): string | undefined {
  return record.sourceSha ?? record.publishedSha
}

function commitsCites(records: readonly WorktreeRunRecord[]): string[] {
  return records.map(commitCite).filter((commit): commit is string => Boolean(commit))
}
