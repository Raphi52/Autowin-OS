/**
 * LE RECENSEMENT DES TRAVAUX NON PUBLIÉS — ce que les copies et les branches de secours portent encore,
 * relevé par git, gardé en mémoire, et refait sur un FAIT, jamais sur une horloge.
 *
 * Pourquoi un relevé gardé : l'activité est lue à chaque rafraîchissement d'interface et à chaque tour
 * d'agent. Sans lui, chaque lecture paierait un appel git pour le compte et deux par branche affichée.
 */
import type { WorktreeState } from '../../shared/worktree-activity-model'
import type { CopiesDesRuns } from './run-worktree-suivi'
import type { VerdictBureau } from './verdict-bureau'

export interface TravailNonPublie {
  agentId: string
  date: string
  fichiers: string[]
  verdict?: VerdictBureau
  /** VRAI quand `fichiers` est l'écho d'une lecture ratée, pas une constatation de vide. */
  lectureEchouee?: boolean
}

interface Releve {
  ids: Set<string>
  apercu: Map<string, { date: string; fichiers: string[] }>
  /** L'état des références git que ce relevé a lu (cf. `generationReferences`). */
  generation: number
}

/**
 * SIX aperçus pour TROIS lignes affichées : le dédoublonnage en consomme (les reprises d'un même travail
 * produisent plusieurs branches), et sans marge la troisième ligne retombait sur un identifiant nu.
 */
const APERCUS_DU_BANDEAU = 6
/** Sur un geste explicite de l'utilisateur : toute la liste, pas un rafraîchissement d'écran. */
const APERCUS_A_LA_DEMANDE = 100

export class RecensementDesTravaux {
  private cache?: Releve
  /** Un seul relevé en vol à la fois : l'écran le redemande à chaque affichage. */
  private enVol?: Promise<void>
  /**
   * Compte les changements de références git vus par la surveillance. Un relevé fait sous une génération
   * plus ancienne a lu un dépôt qui n'existe plus : il est PÉRIMÉ.
   */
  private generationReferences = 0

  constructor(
    private readonly manager: CopiesDesRuns,
    private readonly runs: ReadonlyMap<string, { runId: string; state: WorktreeState }>,
    private readonly emit: () => void
  ) {}

  /**
   * Les références git ont bougé — geste de l'app OU geste fait à la main en ligne de commande
   * (`git update-ref -d`, une branche supprimée). Le relevé est relancé TOUT DE SUITE quand une liste est
   * déjà servie, pour que l'écran se mette à jour ; sinon la prochaine lecture le fera.
   */
  referencesGitChangees(): void {
    this.generationReferences++
    if (this.cache && this.manager.recensementNonPubliesAsync) this.demander()
  }

  /**
   * OUBLIER le relevé parce qu'un ÉVÉNEMENT l'a rendu faux. Sinon un agent qui lit juste après la fin
   * d'un run reçoit l'état d'avant et répond « rien à fusionner ».
   */
  invalider(): void {
    this.cache = undefined
  }

  /**
   * AUCUNE EXPIRATION PAR LE TEMPS. Une durée de vie de 60 s relançait ce relevé, entièrement synchrone,
   * sur le fil qui dessine la fenêtre : dix-huit secondes de gel par minute. `invalider` et
   * `referencesGitChangees` couvrent tous les faits qui changent la réponse.
   */
  lire(): Pick<Releve, 'ids' | 'apercu'> {
    const cache = this.cache
    if (cache && cache.generation === this.generationReferences) return cache
    /*
     * CACHE FROID OU PÉRIMÉ. Quand le gestionnaire sait recenser hors du fil principal, on ne l'attend PAS
     * (14 s de gel au premier affichage) : on rend ce qu'on sait, et le relevé ré-émettra l'activité.
     * L'ANCIEN relevé plutôt qu'une liste vide, qui se lirait « rien à fusionner ».
     */
    if (this.manager.recensementNonPubliesAsync) {
      this.demander()
      return cache ?? { ids: new Set<string>(), apercu: new Map() }
    }
    this.cache = this.releve(
      this.manager.travauxNonPublies?.() ?? [],
      this.manager.apercuTravauxNonPublies?.('HEAD', APERCUS_DU_BANDEAU) ?? [],
      this.generationReferences
    )
    return this.cache
  }

  /**
   * La version BORNÉE et gardée, pour les chemins CHAUDS (`get_state`, injection de prompt).
   *
   * ON NE REND QUE CE QU'ON SAIT DÉCRIRE : une entrée sans aperçu sortirait avec `fichiers: []`, qui se lit
   * « rien dedans ». Le reste est COMPTÉ en dernière ligne, pour ne pas laisser croire la liste complète.
   */
  bornes(): Array<{ agentId: string; date: string; fichiers: string[] }> {
    const { ids, apercu } = this.lire()
    const rendu = [...ids].flatMap((agentId) => {
      const decrit = apercu.get(agentId)
      return decrit ? [{ agentId, date: decrit.date, fichiers: decrit.fichiers }] : []
    })
    const restants = ids.size - rendu.length
    if (restants === 0) return rendu
    const plusieurs = restants > 1
    return [
      ...rendu,
      {
        agentId: plusieurs
          ? `… et ${restants} autres travaux non publiés`
          : '… et 1 autre travail non publié',
        date: '',
        fichiers: [
          plusieurs
            ? `${restants} entrées non détaillées — ouvrir le panneau Workspace pour les voir`
            : '1 entrée non détaillée — ouvrir le panneau Workspace pour la voir'
        ]
      }
    ]
  }

  /** Tous les travaux finis mais non publiés, avec leurs fichiers. Lecture seule, à la demande. */
  tous(): TravailNonPublie[] {
    return this.manager.apercuTravauxNonPublies?.('HEAD', APERCUS_A_LA_DEMANDE) ?? []
  }

  /** LA MÊME LISTE, hors du fil qui dessine la fenêtre (16 s de gel mesurées sur la voie synchrone). */
  async tousAsync(): Promise<TravailNonPublie[]> {
    const releve = await this.manager.recensementNonPubliesAsync?.('HEAD', APERCUS_A_LA_DEMANDE)
    if (!releve) return this.tous()
    const ids = new Set(releve.ids)
    return releve.apercu.filter((entree) => ids.has(entree.agentId))
  }

  /**
   * Enregistre le verdict TRIÉ d'un travail non publié, sans rien supprimer. Sans ce geste, un travail jugé
   * « déjà repris dans la base sous une autre forme » revenait au rafraîchissement suivant, indéfiniment.
   */
  marquerTrie(agentId: string): boolean {
    const marque = this.manager.marquerTravailTrie?.(agentId) === true
    if (marque) this.invalider()
    return marque
  }

  /** Retire le verdict TRIÉ : le travail redevient un candidat à part entière. */
  oublierTrie(agentId: string): boolean {
    const oublie = this.manager.oublierTravailTrie?.(agentId) === true
    if (oublie) this.invalider()
    return oublie
  }

  /**
   * UN RUN QUI TOURNE N'EST PAS UN TRAVAIL OUBLIÉ : sa copie est sale par construction pendant que l'agent
   * y écrit. Le filtre porte sur l'état RÉEL du run ; à sa fin, `invalider` refait le relevé et le travail
   * reparaît s'il n'a pas été publié.
   */
  private releve(
    ids: readonly string[],
    apercus: ReadonlyArray<{ agentId: string; date: string; fichiers: string[] }>,
    generation: number
  ): Releve {
    const enCours = new Set(
      [...this.runs.values()]
        .filter((run) => run.state === 'isolated' || run.state === 'working')
        .map((run) => run.runId)
    )
    return {
      ids: new Set(ids.filter((agentId) => !enCours.has(agentId))),
      apercu: new Map(apercus.map(({ agentId, date, fichiers }) => [agentId, { date, fichiers }])),
      generation
    }
  }

  private demander(): void {
    if (this.enVol) return
    // L'état des références AU DÉPART du relevé : c'est lui que le relevé aura lu.
    const generation = this.generationReferences
    this.enVol = this.manager
      .recensementNonPubliesAsync?.('HEAD', APERCUS_DU_BANDEAU)
      ?.then((r) => {
        this.cache = this.releve(r.ids, r.apercu, generation)
        this.emit()
      })
      .catch(() => {
        // Un dépôt qui ne répond pas ne prouve AUCUNE perte : on n'annonce rien, et le prochain affichage
        // redemandera. Surtout pas de repli synchrone : ce serait le gel.
      })
      .finally(() => {
        this.enVol = undefined
        // Les références ont bougé PENDANT le relevé : il a lu un dépôt déjà dépassé. Un seul relevé en vol
        // à la fois oblige à le refaire ici, sinon la suppression attendrait le prochain changement.
        if (generation !== this.generationReferences) this.demander()
      })
  }
}
