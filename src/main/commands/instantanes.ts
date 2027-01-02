/**
 * Projections de l'état de l'OS vers les instantanés (`AppSnapshot`, `PromptSnapshot`).
 *
 * Code libre sorti de `commands.ts` tel quel (lot 5) ; `commands.ts` ré-exporte ce qu'il
 * exportait déjà, ses importeurs ne changent pas. Dans `commands/`, une VALEUR s'importe d'ici,
 * jamais par `'../commands'` (cycle d'import) : `commands/code-libre.test.ts` le garde.
 *
 * Les fonctions qui prennent le bus (`snapshot`, `snapshotForPrompt` et leurs aides) sont des méthodes de
 * `AppCommandBus` sorties telles quelles (lot 6) ; la classe garde une méthode mince du même nom.
 */

import { tachesDeFondEnCours } from '../providers/taches-de-fond-suivies'
import type { AppSnapshot, PromptSnapshot } from './types'
import type { AppCommandBus } from './commands'
import { pendantOperation } from '../gel/gel-main'
import { skillsInvocables } from './skills'
import { listerCles } from '../app/coffre-cles'
import {
  LEGENDE_RUNS_NON_EXAMINES,
  SEUIL_ROUGE_ANCIEN_JOURS,
  type RunEntry
} from '../dashboards/runs-scan'

/** Projette le statut budget de l'OS sur les trois champs honnêtes du snapshot. */
export function budgetSnapshot(status: {
  pricedSpendUsd: number
  unpricedTurns?: number
  spentIsPartial?: boolean
}): Pick<AppSnapshot, 'budgetUsd' | 'budgetUnpricedTurns' | 'budgetIsPartial'> {
  const unpriced = status.unpricedTurns ?? 0
  return {
    budgetUsd: status.pricedSpendUsd,
    budgetUnpricedTurns: unpriced,
    budgetIsPartial: status.spentIsPartial ?? unpriced > 0
  }
}

/**
 * Le champ `clesDuCoffre` : les NOMS triés, rien d'autre. `listerCles` ne rend déjà ni valeur ni
 * morceau de valeur ; on n'en garde que le nom pour que la longueur ne voyage pas non plus.
 */
export function clesDuCoffrePourLePrompt(): Pick<PromptSnapshot, 'clesDuCoffre'> {
  const noms = listerCles()
    .map((cle) => cle.nom)
    .sort()
  return noms.length > 0 ? { clesDuCoffre: noms } : {}
}

/** Le champ `tachesDeFondSuiviesParAutowin`, ou rien quand aucune tâche relancée ne tourne. */
export function tachesDeFondPourLePrompt(): Pick<PromptSnapshot, 'tachesDeFondSuiviesParAutowin'> {
  const taches = tachesDeFondEnCours()
  if (taches.length === 0) return {}
  return {
    tachesDeFondSuiviesParAutowin: {
      consigne:
        'Ces commandes de fond ont été relancées par Autowin et TOURNENT encore. Si le CLI te dit ' +
        'qu’une tâche s’est arrêtée « before the previous session ended », c’est sa copie à lui. ' +
        'Le résultat de celle d’Autowin reviendra dans ce fil par un tour de reprise automatique : ' +
        'ne la relance pas, n’en lance pas une seconde pour surveiller la même chose.',
      taches: taches.map((t) => ({
        conversationId: t.conversationId,
        tache: t.tache,
        commande: t.commande.length > 300 ? `${t.commande.slice(0, 300)}…` : t.commande,
        depuis: new Date(t.depuis).toISOString()
      }))
    }
  }
}

const JOUR_MS = 24 * 3600_000

/**
 * Un rouge dont le RUN.md n'a pas bougé depuis plus de `SEUIL_ROUGE_ANCIEN_JOURS` jours : la règle du
 * compte hors fenêtre (`raisonDuRegard`) ne le compte plus, et il n'est pas cité non plus. Quand peu de
 * runs partent, les 24 plus récents remontent jusqu'à des rouges de deux mois : le contexte des agents
 * citait encore, le 2026-12-25, des rouges du 11 et du 19 octobre. Date du fichier, pas du journal :
 * une écriture plus tardive ne fait que garder le run cité plus longtemps.
 */
function rougeAncien(run: Pick<RunEntry, 'mtime' | 'summary'>, maintenant: number): boolean {
  return run.summary.status === 'red' && maintenant - run.mtime > SEUIL_ROUGE_ANCIEN_JOURS * JOUR_MS
}

/**
 * Les runs dont l'agent tourne : ouverts, et le plus récent d'un fil qui a une orchestration en vol.
 * `open` se lisait « bloqué » d'un run parti quelques secondes plus tôt. Le plus récent seulement : un
 * run ouvert plus ancien du même fil a été abandonné, l'orchestration en vol n'est pas la sienne.
 */
function runsDontLAgentTourne<T extends Pick<RunEntry, 'session' | 'conversationId' | 'summary'>>(
  runs: readonly T[],
  enVol: (fil: string) => boolean
): Set<T> {
  const filsVus = new Set<string>()
  const enCours = new Set<T>()
  for (const run of runs) {
    const fil = run.conversationId ?? run.session
    if (filsVus.has(fil)) continue
    filsVus.add(fil)
    if (run.summary.status === 'open' && enVol(fil)) enCours.add(run)
  }
  return enCours
}

/**
 * Marqueur de sous-jalons du snapshot. Optionnel : absent, le snapshot se comporte exactement
 * comme avant. Présent (chemin chaud du chat), il IMPUTE le temps à la lecture responsable —
 * `snapshot` seul disait « c'est lent » sans jamais dire OÙ.
 */
export async function snapshot(
  bus: AppCommandBus,
  jalon?: (nom: string) => void
): Promise<AppSnapshot> {
  const runs = await bus.os.runsWithGate()
  jalon?.('snapshot:runs')
  const maintenant = Date.now()
  const enCours = runsDontLAgentTourne(runs, (fil) => bus.orchestrationEnVolSurLeFil(fil))
  return {
    tab: bus.tab,
    activeConversationId: bus.activeConversationId,
    providers: bus.os.registry.ids(),
    roles: bus.os.roles.all(),
    // Les 12 plus récents pour l'affichage, mais un run BLOQUÉ lu plus loin dans la fenêtre n'est
    // jamais coupé : `runsBlocked` filtre CETTE liste, et la coupe à 12 le faisait disparaître.
    runs: runs
      .filter((r, i) => (i < 12 || r.blocked) && !rougeAncien(r, maintenant))
      .map((r) => ({
        subject: r.subject,
        status: r.summary.status,
        // Un run dont l'agent tourne n'est pas bloqué : il n'a encore rien à débloquer.
        blocked: r.blocked && !enCours.has(r),
        ...(enCours.has(r) ? { enCours: true as const } : {}),
        ...(r.summary.decisionAttendue ? { decisionAttendue: true as const } : {})
      })),
    // Seulement les RUN.md qui demandent encore un regard ; le total reste au Board (`runsNonOuverts`).
    // Absent tant que le premier calcul n'est pas fini ; un compte nul (0) est servi tel quel.
    // fix-ok: cause mesurée — un test de vérité (`? :`) jetait le 0 : « rien à regarder » devenait « pas encore calculé ».
    ...(runs.horsFenetreARegarder !== undefined
      ? { runsNonExamines: runs.horsFenetreARegarder }
      : {}),
    // Worktrees encore vivants côté Autowin : ce qui n'y figure plus a été nettoyé/fermé. C'est LA
    // sonde qui manquait pour répondre « le workspace s'est fermé ? » sans hausser les épaules.
    worktrees: bus.jalonne(jalon, 'snapshot:worktrees', () =>
      (bus.os.getWorktreeActivity?.() ?? []).map((w) => ({
        workspacePath: w.workspacePath ?? w.worktreePath ?? '',
        state: String(w.state),
        ...(w.conversationId ? { conversationId: w.conversationId } : {})
      }))
    ),
    // La variante BORNEE (cache 60 s, six entrees) — jamais celle sans borne, reservee au geste
    // explicite de l'utilisateur : `snapshotForPrompt()` passe ici a CHAQUE tour d'agent, et le
    // recensement complet coute 76 processus git / 10,4 s sur ce depot (mesure du 2026-08-26).
    // Absent = rien n'attend : un tableau vide, jamais `undefined`.
    travauxNonPublies: bus.jalonne(
      jalon,
      'snapshot:travauxNonPublies',
      () => bus.os.travauxNonPubliesBornes?.() ?? []
    ),
    ...budgetSnapshot(bus.os.budget()),
    // EN DERNIER, toujours : c'est la seule liste sans borne (908 fils le 2026-10-22). Placee en
    // tete, elle faisait depasser les 120 000 caracteres de `resultat-de-commande-borne.ts` et la
    // coupe emportait `travauxNonPublies`, jamais lu. Ici, la coupe ne retire que les
    // fils les plus anciens.
    // La date du dernier message utilisateur vient du résumé, pas des messages : un fil archivé n'aura
    // plus ses messages en mémoire, et son résumé doit suffire à la photo.
    conversations: bus.os.conversations
      .listResumes()
      // Le nom `category` de CETTE sortie est un contrat d'agent : il reste, sa source devient
      // `provider` (les deux valeurs etaient toujours egales).
      .map((c) => ({
        id: c.id,
        title: c.title,
        category: c.provider,
        updatedAt: c.updatedAt,
        ...(c.lastUserMessageAt !== undefined ? { lastUserMessageAt: c.lastUserMessageAt } : {}),
        ...(bus.filAuTravail(c.id) ? { tourEnCours: true } : {})
      }))
  }
}

/** Exécute `lecture` puis pose le jalon : le temps mesuré est celui de CETTE lecture. */
export function jalonne<T>(
  jalon: ((nom: string) => void) | undefined,
  nom: string,
  lecture: () => T
): T {
  /*
   * L'operation est DECLAREE au detecteur de gel avant d'etre jouee. C'est ce qui permet a un
   * « ce programme ne repond pas » d'etre ATTRIBUE a une lecture nommee plutot que deduit : si la
   * boucle d'evenements se fige ici, le battement du main journalise CE nom.
   */
  return pendantOperation(nom, () => {
    const valeur = lecture()
    jalon?.(nom)
    return valeur
  })
}

export function travauxNonAnnonces(
  bus: AppCommandBus,
  travaux: Array<{ agentId: string; date: string; fichiers: string[] }>
): Array<{ agentId: string; date: string; fichiers: string[] }> {
  const nouveaux = travaux.filter((travail) => !bus.travauxDejaAnnonces.has(travail.agentId))
  for (const travail of nouveaux) bus.travauxDejaAnnonces.add(travail.agentId)
  return nouveaux
}

/**
 * Les repères de coût du fil du TOUR (jamais de l'onglet affiché : un tour peut se jouer dans un fil
 * que l'utilisateur ne regarde pas). Absents tant que rien n'est mesuré : une légende seule ne dit rien.
 */
function reperesDeCoutPourLePrompt(
  bus: AppCommandBus,
  conversationId: string | undefined
): Pick<PromptSnapshot, 'reperesDeCout'> {
  const reperes = bus.os.reperesDeCout?.(conversationId)
  if (!reperes?.ceFil) return {}
  return { reperesDeCout: reperes }
}

/** En dessous, la relance suit d'ordinaire la fin des agents en cours : rien à dire à l'agent. */
const RETARD_A_DIRE_MS = 60 * 60_000

function appEnRetardPourLePrompt(bus: AppCommandBus): Pick<PromptSnapshot, 'appEnRetard'> {
  const relance = bus.relanceEnAttente?.()
  const attente = relance ? Date.now() - relance.attendDepuis : 0
  if (!relance || attente < RETARD_A_DIRE_MS) return {}
  const demarreeLe = new Date(relance.demarreLe).toISOString()
  return {
    appEnRetard: {
      demarreeLe,
      attendDepuisHeures: Math.floor(attente / RETARD_A_DIRE_MS),
      consigne:
        'L’app ouverte n’a pas chargé les corrections d’Autowin écrites depuis son démarrage : elle ' +
        'attend que plus aucun agent ne tourne. Défaut d’Autowin constaté : regarde d’abord s’il est ' +
        `déjà corrigé (\`git log --since=${demarreeLe} -- src\` dans le dépôt d’Autowin) ; si oui, ` +
        'n’enquête pas de nouveau. Une correction d’Autowin se dit « pas encore active, l’app attend ' +
        'depuis N h », jamais « active au prochain repos ». Si ce retard coûte à l’utilisateur, dis-le-lui ' +
        'une fois dans ce fil : le bouton de l’avertissement du menu retient les nouveaux départs et ' +
        'redémarre à la fin des agents en cours. Ce choix est le sien.'
    }
  }
}

/** Version réduite pour l'injection prompt — voir {@link PromptSnapshot}. */
export async function snapshotForPrompt(
  bus: AppCommandBus,
  jalon?: (nom: string) => void,
  /** Fil du tour : seuls ses repères de coût sont servis. */
  conversationId?: string
): Promise<PromptSnapshot> {
  const full = await bus.snapshot(jalon)
  // Une seule lecture : elle relit les skills et leurs réglages sur le disque.
  const skillsDisponibles = skillsInvocables()
  return {
    tab: full.tab,
    activeConversationId: full.activeConversationId,
    providers: full.providers,
    runsBlocked: full.runs
      .filter((r) => r.blocked)
      .map((r) => ({
        subject: r.subject,
        status: r.status,
        ...(r.decisionAttendue ? { decisionAttendue: true as const } : {})
      })),
    // Le nombre voyage avec sa légende : seul, `runsNonExamines: 128` se lit « 128 non examinés ».
    ...(full.runsNonExamines !== undefined
      ? { runsNonExamines: full.runsNonExamines, runsNonExaminesLegende: LEGENDE_RUNS_NON_EXAMINES }
      : {}),
    conversationsCount: full.conversations.length,
    ...(skillsDisponibles.length > 0 ? { skillsDisponibles } : {}),
    ...clesDuCoffrePourLePrompt(),
    ...reperesDeCoutPourLePrompt(bus, conversationId),
    ...appEnRetardPourLePrompt(bus),
    ...(bus.travauxNonAnnonces(full.travauxNonPublies).length > 0
      ? {
          travauxNonFusionnes: {
            compte: full.travauxNonPublies.length,
            consigne:
              `${full.travauxNonPublies.length} travail(aux) terminé(s) ne sont PAS dans la base. ` +
              'Invoque le skill `git` pour les trier un par un (fusionner / jeter / laisser) : ' +
              'il juge sur le CONTENU, car le plus souvent le travail est déjà présent sous une ' +
              'autre implémentation. Ne conclus JAMAIS « rien à fusionner » sans l’avoir fait — un ' +
              '`git status` dans l’arbre principal ne voit pas ces copies isolées. ' +
              // Cette liste a déjà été prise pour le périmètre entier : quatre `/salvage` de suite
              // le 2026-09-02, parce que deux remises de côté vieilles d'un jour — dont une portant
              // un vrai bug — n'étaient citées nulle part ici. Un compte de N cadre le balayage à N
              // si on ne dit pas le contraire.
              'Cette liste est un POINT DE DÉPART, pas le périmètre : le skill balaye AUSSI les ' +
              'remises de côté (`git stash`), les copies orphelines et les branches jamais ' +
              'fusionnées. Termine le balayage entier dans la MÊME passe — ne rends pas la main ' +
              'sur une cachette repérée mais non triée.',
            apercu: full.travauxNonPublies
          }
        }
      : {}),
    ...tachesDeFondPourLePrompt()
  }
}
