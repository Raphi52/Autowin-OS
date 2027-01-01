import { ajouterLots } from './plan-de-lots'
import { ENTETE_DEFAUTS_DU_JUGE } from './plan-de-lots-messages'
import { travailDuLot } from './plan-de-lots-transitions'
import type { LotDuPlan, PlanDeLots } from './plan-de-lots-contrats'

/**
 * APRÈS UN REFUS DU JUGE FINAL, LA CORRECTION PART TOUTE SEULE (2026-12-26, demande de l'utilisateur :
 * « après le juge final faut pas s'arrêter, faut corriger »). Mesuré sur les 39 plans jugés du poste :
 * 16 refus, aucun rejugé. L'app réveillait le chef pour qu'il explique le blocage ; ce qu'il corrigeait
 * lui-même ne repassait jamais devant le juge, et le plan restait « bloqué ».
 *
 * L'app ajoute donc elle-même un lot qui porte les défauts : l'ajout remet le plan en route, rappelle ce
 * refus au juge suivant (`refusPrecedents`), et le juge repasse quand le lot est fait.
 */

/**
 * Chaque essai paie un lot, la suite complète et un juge ; un juge trouve toujours une remarque de plus.
 * Au-delà, le chef reprend la main. Même nombre que les refus rappelés au juge (`REFUS_RAPPELES_MAX`).
 */
export const CORRECTIONS_MAX = 3

/**
 * LE TEMPS D'UNE CORRECTION EST BORNÉ PAR L'APP. Mesuré du 29 au 30/12/2026 sur trois plans : 122, 537,
 * 845 et 149 min par correction, surtout en simulations rejouées pour des chiffres d'équilibrage. La
 * consigne « deux réglages, puis rends l'écart » était écrite dans deux d'entre elles, sans effet.
 * À `CORRECTION_A_LIVRER_MS` de travail, l'app ordonne au lot de livrer, puis le redit à chaque rappel.
 */
export const CORRECTION_A_LIVRER_MS = 60 * 60_000
export const RAPPEL_DE_LIVRAISON_MS = 30 * 60_000
/** Passé ce travail cumulé, un refus de plus revient au chef : l'utilisateur tranche, rien ne repart seul. */
export const CORRECTIONS_BUDGET_MS = 2 * 60 * 60_000

const TITRE_CORRECTION = 'Correction du contrôle final'

/** Reconnu à son titre : un plan déjà sur disque n'a pas d'autre marque. */
const estUneCorrection = (lot: Pick<LotDuPlan, 'titre'>): boolean =>
  lot.titre.startsWith(`${TITRE_CORRECTION} (essai `)

/** Le travail des corrections parties depuis le dernier accord du juge. */
function travailDesCorrections(plan: PlanDeLots): number {
  const essais = plan.correctionsDuJuge ?? 0
  if (!essais) return 0
  return plan.lots
    .filter(estUneCorrection)
    .slice(-essais)
    .reduce((total, lot) => total + (lot.fin === undefined ? 0 : travailDuLot(lot, lot.fin)), 0)
}

/** Les corrections en cours à qui l'app doit ordonner de livrer maintenant. */
export function correctionsALivrer(plan: PlanDeLots, maintenant: number): LotDuPlan[] {
  if (plan.statut !== 'en-cours') return []
  return plan.lots.filter(
    (lot) =>
      lot.etat === 'en-cours' &&
      !lot.repriseEnFile &&
      lot.passage !== undefined &&
      estUneCorrection(lot) &&
      travailDuLot(lot, maintenant) >=
        CORRECTION_A_LIVRER_MS + RAPPEL_DE_LIVRAISON_MS * (lot.ordresDeLivrer ?? 0)
  )
}

/** Les rappels déjà échus sont comptés d'un coup : une app longtemps fermée n'en envoie qu'un. */
export function noterOrdreDeLivrer(plan: PlanDeLots, rang: number, maintenant: number): PlanDeLots {
  const ordresDus = (lot: LotDuPlan): number =>
    1 +
    Math.floor(
      Math.max(0, travailDuLot(lot, maintenant) - CORRECTION_A_LIVRER_MS) / RAPPEL_DE_LIVRAISON_MS
    )
  return {
    ...plan,
    lots: plan.lots.map((l) => (l.rang === rang ? { ...l, ordresDeLivrer: ordresDus(l) } : l))
  }
}

export function ordreDeLivrer(lot: LotDuPlan, maintenant: number): string {
  const minutes = Math.floor(travailDuLot(lot, maintenant) / 60_000)
  return [
    `Message automatique de l’app : cette correction travaille depuis ${minutes} min, sa limite est de ${CORRECTION_A_LIVRER_MS / 60_000} min. Livre maintenant.`,
    '- Arrête tes simulations et tes mesures en cours (les tiennes seulement, par leur PID) et n’en lance aucune autre, sauf la preuve qu’un défaut réclame : laisse-la finir.',
    '- Garde ce qui est corrigé et le meilleur réglage déjà mesuré ; remets l’ancien réglage si aucun essai n’est meilleur.',
    '- Joue seulement les tests qui visent tes fichiers, puis termine.',
    '- Rends le reste en écart, une ligne chacun : visé, obtenu, commande de mesure. L’utilisateur tranchera.'
  ].join('\n')
}

/**
 * Le 31/12/2026 (plan-502d009e), le contrôle final réclamait un essai complet de 23 min, que la limite de
 * 10 min interdisait : la correction ne pouvait que désobéir, ou être refusée pour la même raison.
 */
const PREUVE_LONGUE_PERMISE =
  'Seule exception : la preuve qu’un défaut réclame nommément (essai complet, parcours rejoué) se joue une fois, en arrière-plan, après les corrections, même si elle est plus longue.'

/** La part des défauts dans la demande du lot : la consigne tient dans le reste de `DEMANDE_MAX`. */
const DEFAUTS_MAX = 2_800
/** Dans le fil, assez pour reconnaître le défaut : son texte entier est dans la demande du lot. */
const DEFAUT_AFFICHE_MAX = 400

function numeroter(defauts: readonly string[], parDefaut: number): string {
  return defauts
    .map((brut, i) => {
      const suivi = brut.replace(/\s+/g, ' ').trim()
      const texte = suivi.charAt(0).toUpperCase() + suivi.slice(1)
      return `${i + 1}. ${texte.length > parDefaut ? `${texte.slice(0, parDefaut)}…` : texte}`
    })
    .join('\n')
}

export interface CorrectionDuJuge {
  plan: PlanDeLots
  /** Le message écrit dans le fil du chef : c'est là que l'utilisateur lit l'avis du juge. */
  annonce: string
}

/**
 * Le plan refusé par le juge, étendu du lot qui le corrige. `undefined` quand le chef doit reprendre la
 * main : essais ou temps épuisés, juge indisponible, suite complète rouge (aucun juge n'a parlé), refus déjà
 * rendu au chef, ou plan arrêté par l'utilisateur.
 */
export function correctionDuJuge(plan: PlanDeLots): CorrectionDuJuge | undefined {
  const avis = plan.jugementFinal
  if (plan.statut !== 'bloque' || avis?.etat !== 'refuse' || avis.avantLeJuge || avis.chefPrevenu)
    return undefined
  const essai = (plan.correctionsDuJuge ?? 0) + 1
  if (essai > CORRECTIONS_MAX || travailDesCorrections(plan) >= CORRECTIONS_BUDGET_MS)
    return undefined
  const defauts = avis.objections?.length ? avis.objections : [avis.detail]
  const ajout = ajouterLots(plan, [
    {
      titre: `${TITRE_CORRECTION} (essai ${essai} sur ${CORRECTIONS_MAX})`,
      demande: [
        '/build Corrige les défauts que le contrôle final a relevés sur le travail réuni de ce plan. Ils sont listés plus bas.',
        'Vérifie d’abord chacun sur les fichiers réels, puis corrige sa cause partout où elle se retrouve, y compris ailleurs qu’aux endroits cités, et complète le test qui l’aurait vu. Le reste du plan est déjà accepté : reste sur ces défauts. Un défaut qui n’existe plus se réfute par sa preuve. Le contrôle final repasse tout seul après ce lot.',
        `Tu as ${CORRECTION_A_LIVRER_MS / 60_000} min : corrige d’abord ce qui se corrige vite, et n’attends jamais une commande de plus de 10 min (réduis la mesure : moins de tirages, durée plus courte). ${PREUVE_LONGUE_PERMISE} Un défaut qui dépend de l’utilisateur (règle nouvelle, programme ouvert chez lui) se rend tel quel, sans travail.`,
        ...(essai > 1
          ? [
              'La correction précédente n’a pas suffi : cherche pourquoi dans les lots « Correction du contrôle final », et change d’approche.'
            ]
          : []),
        '',
        ENTETE_DEFAUTS_DU_JUGE,
        numeroter(defauts, Math.floor(DEFAUTS_MAX / defauts.length))
      ].join('\n'),
      critere:
        'Chaque défaut relevé par le contrôle final est corrigé, ou réfuté par sa preuve : test rejoué avec son code de sortie, ou capture lue pour un écran. Un chiffre visé qui a résisté à deux réglages mesurés est rendu en écart : visé, obtenu, commande de mesure.'
    }
  ])
  if (!ajout.ok) return undefined
  const nombre = `${defauts.length} défaut${defauts.length > 1 ? 's' : ''}`
  return {
    plan: { ...ajout.plan, correctionsDuJuge: essai },
    annonce: [
      `🔎 **Contrôle final : ${nombre} à corriger.** La correction part toute seule (lot ${ajout.plan.lots.length}, essai ${essai} sur ${CORRECTIONS_MAX}), puis le contrôle final repasse.`,
      '',
      numeroter(defauts, DEFAUT_AFFICHE_MAX)
    ].join('\n')
  }
}

/** Ce que le fil du chef apprend quand le juge accepte enfin ; rien s'il a accepté du premier coup. */
export function annonceDAccord(plan: PlanDeLots): string | undefined {
  const essais = plan.correctionsDuJuge ?? 0
  if (plan.jugementFinal?.etat !== 'accepte' || !essais) return undefined
  return `✅ **Contrôle final : plus aucun défaut**, après ${essais} correction${essais > 1 ? 's' : ''}. Le plan « ${plan.titre} » est terminé.`
}
