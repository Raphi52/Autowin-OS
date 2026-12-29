import { ajouterLots } from './plan-de-lots'
import { ENTETE_DEFAUTS_DU_JUGE } from './plan-de-lots-messages'
import type { PlanDeLots } from './plan-de-lots-contrats'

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
 * main : essais épuisés, juge indisponible, suite complète rouge (aucun juge n'a parlé), refus déjà
 * rendu au chef, ou plan arrêté par l'utilisateur.
 */
export function correctionDuJuge(plan: PlanDeLots): CorrectionDuJuge | undefined {
  const avis = plan.jugementFinal
  if (plan.statut !== 'bloque' || avis?.etat !== 'refuse' || avis.avantLeJuge || avis.chefPrevenu)
    return undefined
  const essai = (plan.correctionsDuJuge ?? 0) + 1
  if (essai > CORRECTIONS_MAX) return undefined
  const defauts = avis.objections?.length ? avis.objections : [avis.detail]
  const ajout = ajouterLots(plan, [
    {
      titre: `Correction du contrôle final (essai ${essai} sur ${CORRECTIONS_MAX})`,
      demande: [
        '/build Corrige les défauts que le contrôle final a relevés sur le travail réuni de ce plan. Ils sont listés plus bas.',
        'Vérifie d’abord chacun sur les fichiers réels, puis corrige sa cause partout où elle se retrouve, y compris ailleurs qu’aux endroits cités, et complète le test qui l’aurait vu. Le reste du plan est déjà accepté : reste sur ces défauts. Un défaut qui n’existe plus se réfute par sa preuve. Le contrôle final repasse tout seul après ce lot.',
        // plan-b5c66240 (29/12/2026) : « corrigé ou réfuté », sans autre issue, et 7 h de simulations pour un seul chiffre.
        'Un chiffre visé qui résiste à deux réglages mesurés ne se poursuit pas : garde le meilleur réglage mesuré et rends l’écart (visé, obtenu, commande de mesure), que l’utilisateur tranchera.',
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
