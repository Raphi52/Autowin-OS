import type { LotDuPlan, PlanDeLots, StatutDuPlan } from '../../shared/plan-de-lots-contrats'
import type { EtapeDeQuete, SuiviDEtape } from '../../shared/quetes'

/**
 * UN « RESTE À FAIRE » DÉJÀ PRIS EN CHARGE. Une réponse range sous « Reste à faire » ce qu'un lot, le
 * contrôle final du plan ou un autre fil est en train de faire. Proposé à lancer, ce travail partirait
 * deux fois. Seul ce que l'étape annonce en SUJET dit qui s'en occupe : « un défaut du lot 3 » n'est pas
 * le lot 3. Le reste du chef attend la fin de son plan : réveillé à ce moment, il redit ce qui manque.
 */
const LOTS_EN_SUJET =
  /^(?:(?:attendre|finir|terminer)\s+)?(?:la fin (?:du|des)\s+|les?\s+)?lots?\s+(\d+(?:\s*(?:,|et|à)\s*\d+)*)(?!\d)/iu
const REPORTE_A_UN_LOT = /\bau lot (\d+)\s*\.?$/iu
const CONTROLE_FINAL =
  /^(?:faire\s+)?(?:l[ae]\s+)?(?:relecture|jugement|juge|contrôle)\s[^.:;]*(?:du plan|finale?|commune)(?!\p{L})/iu
const FIL_EN_SUJET = /^(?:dans\s+|le fil\s+)?(conv-\d+)(?!\d)/iu

const HORS_DU_PLAN = /\b(?:hors|pas dans)\s+(?:de\s+)?(?:ce|du|le)\s+plan(?!\p{L})/iu

/** L'app fait avancer ces plans sans geste de l'utilisateur. */
const PLANS_QUI_AVANCENT: ReadonlySet<StatutDuPlan> = new Set(['en-cours', 'suspendu-quota'])
/** Un lot en échec ou arrêté attend une décision : personne ne s'en occupe. */
const LOTS_QUI_AVANCENT: ReadonlySet<LotDuPlan['etat']> = new Set([
  'a-faire',
  'en-cours',
  'a-recevoir',
  'attend-publication'
])

function rangsNommes(texte: string): number[] {
  const liste = LOTS_EN_SUJET.exec(texte)?.[1] ?? REPORTE_A_UN_LOT.exec(texte)?.[1] ?? ''
  const rangs: number[] = []
  for (const [, lien, nombre] of liste.matchAll(/(,|et|à)?\s*(\d+)/giu)) {
    const rang = Number(nombre)
    const debut = rangs.at(-1)
    // Borné : « lots 2 à 9999 » dans une réponse ne doit pas remplir la mémoire.
    if (lien === 'à' && debut !== undefined && rang - debut < 100)
      for (let n = debut + 1; n < rang; n += 1) rangs.push(n)
    rangs.push(rang)
  }
  return rangs
}

const enCours = (conversationId: string): SuiviDEtape => ({
  etat: 'en-cours',
  preuve: 'en-cours',
  conversationId
})

/** Qui s'occupe déjà de cette étape à venir, ou `undefined` si elle attend vraiment d'être lancée. */
export function travailDejaConfie(
  { texte, titre, conversationId, quand = 0 }: EtapeDeQuete,
  plans: readonly PlanDeLots[],
  filsAuTravail: ReadonlySet<string>
): SuiviDEtape | undefined {
  const dit = texte ?? titre
  const autreFil = FIL_EN_SUJET.exec(dit)?.[1]?.toLowerCase()
  if (autreFil)
    return autreFil !== conversationId && filsAuTravail.has(autreFil)
      ? enCours(autreFil)
      : undefined
  // Un fil mène plusieurs plans à la suite : « lot 7 » est celui du plan d'alors, pas du dernier.
  const plan = plans.findLast(
    (p) =>
      p.statut !== 'remplace' &&
      p.creeLe <= quand &&
      (p.chef === conversationId || p.lots.some((l) => l.fil === conversationId))
  )
  if (!plan) return undefined
  const avance = PLANS_QUI_AVANCENT.has(plan.statut)
  const rangs = rangsNommes(dit)
  if (!rangs.length) {
    if (!CONTROLE_FINAL.test(dit))
      return avance && plan.chef === conversationId && !HORS_DU_PLAN.test(dit)
        ? { etat: 'en-cours', preuve: 'plan', conversationId: plan.chef }
        : undefined
    if (avance) return enCours(plan.chef)
    return plan.statut === 'termine'
      ? { etat: 'faite', preuve: 'controle', conversationId: plan.chef }
      : undefined
  }
  const lots = rangs.map((rang) => plan.lots.find((l) => l.rang === rang))
  if (!lots.every((lot) => lot !== undefined)) return undefined
  const restants = lots.filter((lot) => lot.etat !== 'fait')
  if (restants.length) {
    if (!avance || !restants.every((lot) => LOTS_QUI_AVANCENT.has(lot.etat))) return undefined
    const actif = restants.find((lot) => lot.etat === 'en-cours') ?? restants[0]
    return enCours(actif.fil ?? plan.chef)
  }
  // Un lot fini AVANT que l'étape soit écrite n'a pas pu la traiter.
  const fin = Math.max(...lots.map((lot) => lot.fin ?? 0))
  return fin > quand
    ? {
        etat: 'faite',
        preuve: 'controle',
        quand: fin,
        conversationId: lots[lots.length - 1].fil ?? plan.chef
      }
    : undefined
}
