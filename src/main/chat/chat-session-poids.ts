/**
 * COUPE AUTOMATIQUE DE LA SESSION QUAND LE FIL DEVIENT TROP LOURD.
 *
 * Sur Claude CLI, Autowin REPREND la session (`--resume`) et n'envoie que le dernier message :
 * tout le transcript — raisonnement et appels d'outils compris — est rejoue par le CLI a chaque
 * tour. Mesure du 2026-09-17 : Autowin poussait 4 779 caracteres (~1,2 k tokens) et
 * l'appel etait facture 491 636 tokens d'entree. Mediane sur 8 891 appels journalises : 210 979
 * tokens d'entree par appel. Autowin ne voyait donc PAS 99 % de ce qu'il payait en reinjection.
 *
 * Le SEUL levier existant etait le bouton « Compacter », manuel (`compactionsAbouties`). Ici on
 * automatise le meme chemin : au-dela d'un seuil d'occupation, la cle de session change, la
 * session CLI est oubliee, et le tour repart sur le fil aplati d'Autowin — les bulles finales et
 * les resultats d'action resumes (`flattenChatPartsForModel`), borne a 40 messages / 60 k tokens.
 *
 * UN TOUR LOURD, UNE COUPE : on compte les TOURS finis au-dessus du seuil. La session d'un tour
 * lourd est toujours coupee, donc le tour suivant part d'une session neuve ; s'il finit lourd lui
 * aussi, c'est cette session neuve qui est a couper. Ne compter que les passages sous -> au-dessus
 * laissait un fil reste lourd sans aucune coupe : 14 tours de suite, de 398 100 a 742 353 tokens.
 * Une vieille ligne lourde ne re-perime rien : le compte ne monte qu'avec un nouveau tour lourd.
 */

/** Ce que la coupe lit d'une entree du journal d'activite. */
export interface OccupationTour {
  readonly kind?: string
  /** Occupation de la fenetre au DERNIER appel du tour — jamais le cumul `inputTokens`. */
  readonly derniereEntree?: number
  /** Un tour s'ecrit souvent en plusieurs lignes : elles ne valent qu'une coupe. */
  readonly turnId?: string
}

/**
 * LES TYPES QUI SONT DES TOURS DE CHAT. La version d'origine ne lisait que `chat` ; or le reglement
 * d'usage (`activity/chat-usage-settlement.ts`) ecrit `chat-usage` depuis le 2026-08-04, et c'est
 * la SEULE ligne qui porte `derniereEntree`. La coupe n'a donc jamais joue. Mesure du kaizen
 * 2026-10-19 : six tours sur la meme session CLI, jusqu'a 582 617 tokens au dernier appel
 * du tour 8ce6230c-374c-4de3-9429-583a648e286c ; sur le poste, 589 entrees au-dela de 200 k dans
 * 91 fils. `chat` reste lu pour les anciens journaux ; `chat-recovered` (appel repris apres
 * redemarrage) est un tour de chat aussi, ignore tant qu'il ne porte pas d'occupation.
 */
const TOURS_DE_CHAT = new Set(['chat', 'chat-usage', 'chat-recovered'])

/**
 * SEUIL PAR DEFAUT — 200 000 tokens d'occupation.
 *
 * Choix de politique, pas une constante physique : c'est la fenetre entiere des modeles 200 k
 * (`shared/context-gauge.ts`) et un cinquieme de celle d'Opus. Au-dela, ce qui est rejoue n'est
 * plus le fil utile mais son historique d'outils.
 */
export const SEUIL_COUPE_SESSION_TOKENS = 200_000

/** Seuil effectif : surchargeable par `AUTOWIN_SESSION_RESET_TOKENS` (0 = coupe desactivee). */
export function seuilCoupeSession(env: NodeJS.ProcessEnv = process.env): number {
  const brut = env.AUTOWIN_SESSION_RESET_TOKENS
  if (brut === undefined || brut.trim() === '') return SEUIL_COUPE_SESSION_TOKENS
  const valeur = Number(brut)
  if (!Number.isFinite(valeur) || valeur < 0) return SEUIL_COUPE_SESSION_TOKENS
  return valeur
}

/**
 * Combien de tours de ce fil ont fini au-dessus du seuil d'occupation. Entre dans la cle de
 * session : chaque tour lourd supplementaire perime la session du fournisseur.
 */
export function coupesParPoids(
  entrees: readonly OccupationTour[],
  seuil: number = seuilCoupeSession()
): number {
  if (!Number.isFinite(seuil) || seuil <= 0) return 0
  let coupes = 0
  const toursComptes = new Set<string>()
  for (const entree of entrees) {
    if (!entree.kind || !TOURS_DE_CHAT.has(entree.kind)) continue
    const occupation = entree.derniereEntree
    if (typeof occupation !== 'number' || !Number.isFinite(occupation) || occupation <= 0) continue
    if (occupation <= seuil) continue
    if (entree.turnId) {
      if (toursComptes.has(entree.turnId)) continue
      toursComptes.add(entree.turnId)
    }
    coupes += 1
  }
  return coupes
}
