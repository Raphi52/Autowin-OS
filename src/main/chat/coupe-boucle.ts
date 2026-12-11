/**
 * COUPE-CIRCUIT DE BOUCLE — la règle « ne relance pas à l'identique en aveugle »
 * n'était que de la prose dans le prompt. Ici elle est tenue par le code : on observe chaque
 * résultat d'outil d'un tour et on rend un motif d'arrêt quand l'agent tourne en rond.
 *  - le MÊME appel (outil + arguments) rend le MÊME résultat `MEME_APPEL_MAX` fois ;
 *  - `ECHECS_D_AFFILEE_MAX` ESSAIS échouent d'affilée, sans un seul succès entre eux.
 *
 * UN ESSAI = UN MESSAGE DU MODÈLE, pas un outil (conv-2368, 04/12/2026). Le modèle a envoyé
 * 8 modifications d'un seul message vers le dossier partagé ; le garde de la copie de travail
 * les a refusées une à une (« refais-la dans ta copie »), le compteur a atteint 8 et a tué le
 * tour avant que le modèle ait lu UN SEUL de ces refus : son message n'était même pas fini.
 * Des appels d'un même message échouent ensemble sans que le modèle ait pu se corriger : ils
 * ne comptent qu'une fois. Sans identifiant de message, chaque appel compte (comportement d'avant).
 */
import { createHash } from 'node:crypto'
import { ProviderCallError } from '../providers/types'

export const MEME_APPEL_MAX = 4
export const ECHECS_D_AFFILEE_MAX = 8

/**
 * L'arrêt du coupe-circuit est un VERDICT, pas une panne : le rejouer à l'identique refait la
 * boucle (conv-2368 : le rejeu « ordinaire » a relu les mêmes fichiers et renvoyé les mêmes
 * 8 modifications au même endroit, 86 s plus tard, pour le même arrêt). Non rejouable.
 */
export function erreurDeBoucle(motif: string): ProviderCallError {
  return new ProviderCallError(motif, { code: 'boucle-detectee', retryable: false })
}

/**
 * CE QUE LE COUPE-CIRCUIT COMPARE (2026-11-13). Le texte d'un résultat d'outil, plus une empreinte
 * courte de chaque image. Le texte seul (`claudeToolResultText`) est vide pour un Read d'image : une
 * photo refaite au même chemin après chaque correction passait pour « le même résultat », et la 4e
 * relecture coupait le tour — mesuré sur le lot 2 du plan-9817a640, 73 minutes de travail perdues.
 */
export function sortieComparable(contenu: unknown): string {
  if (typeof contenu === 'string') return contenu
  if (!Array.isArray(contenu)) return ''
  return contenu
    .map((bloc) => {
      if (!bloc || typeof bloc !== 'object') return ''
      const b = bloc as { type?: unknown; text?: unknown; source?: { data?: unknown } }
      if (typeof b.text === 'string') return b.text
      if (b.type === 'image' && typeof b.source?.data === 'string')
        return `[image ${createHash('sha1').update(b.source.data).digest('hex').slice(0, 16)}]`
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

/**
 * Les outils qui REGARDENT sans rien changer (Claude, Gemini, outils d'Autowin par leur suffixe).
 * Leur sortie peut changer d'un appel à l'autre (une capture d'un écran qui s'anime) sans que
 * l'agent ait rien fait : elle ne compte pas comme un pas en avant.
 */
const LECTURE_SEULE =
  /^(?:Read|Grep|Glob|LS|NotebookRead|ToolSearch|TaskList|TaskGet|TaskOutput|WebSearch|WebFetch|read_file|list_files|list_dir|find_in_files|grep_search|find_by_name|view_file|view_file_outline|view_code_item|search_web|read_url_content|retrospective)$|(?:^|_)(?:observer|observe|lire|read|capture|console|query|search|graph|get_state|status|list)$/i

export function outilEnLectureSeule(outil: string): boolean {
  return LECTURE_SEULE.test(outil.replace(/^mcp_{1,2}[a-z0-9-]+?_{1,2}/i, ''))
}

export function creerCoupeBoucle(
  limites = { memeAppel: MEME_APPEL_MAX, echecs: ECHECS_D_AFFILEE_MAX }
): {
  observer(
    outil: string,
    entree: unknown,
    echec: boolean,
    sortie: string,
    message?: string
  ): string | undefined
} {
  /** Par appel (outil + arguments + résultat) : combien de fois d'affilée, et à quelle époque. */
  const vus = new Map<string, { n: number; epoque: number }>()
  /**
   * L'ÉPOQUE avance à chaque ACTION qui rend un résultat jamais vu : le monde a bougé (conv-2474,
   * 11/12/2026 — l'app relancée sur un autre thème entre deux gestes de survol identiques, coupés au
   * 4e thème). Un appel rejoué dans une autre époque repart à 1 ; rejoué sans que rien n'ait bougé,
   * il s'additionne. Une LECTURE (`outilEnLectureSeule`) n'avance jamais l'époque, même si sa
   * sortie change : regarder n'est pas agir. Prix accepté : une boucle qui intercale une action à
   * sortie toujours neuve (une commande qui affiche l'heure) n'est plus vue ici ; les échecs
   * d'affilée restent comptés.
   */
  let epoque = 0
  let echecs = 0
  /** Le message du modèle dont un échec a déjà été compté : ses autres échecs ne recomptent pas. */
  let messageCompte: string | undefined
  return {
    /**
     * Rend le motif d'arrêt, ou `undefined` si le tour peut continuer. `message` : l'identifiant
     * du message du modèle qui a demandé l'appel (des appels parallèles le partagent).
     */
    observer(
      outil: string,
      entree: unknown,
      echec: boolean,
      sortie: string,
      message?: string
    ): string | undefined {
      if (!echec) {
        echecs = 0
        messageCompte = undefined
      } else if (message === undefined || message !== messageCompte) {
        echecs += 1
        messageCompte = message
      }
      const cle = `${outil}\u0000${JSON.stringify(entree ?? null)}\u0000${sortie}`
      const avant = vus.get(cle)
      if (!avant && !outilEnLectureSeule(outil)) epoque += 1
      const n = avant && avant.epoque === epoque ? avant.n + 1 : 1
      vus.set(cle, { n, epoque })
      if (n >= limites.memeAppel)
        return `boucle détectée : ${outil} appelé ${n} fois avec les mêmes arguments et le même résultat — tour arrêté`
      if (echecs >= limites.echecs)
        return `boucle détectée : ${echecs} essais d'affilée sans un seul outil réussi — tour arrêté`
      return undefined
    }
  }
}
