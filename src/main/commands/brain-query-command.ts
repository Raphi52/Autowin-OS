import type { BrainRetrievalStatus, BrainUnavailableReason } from '../brain/brain-retrieval'

/**
 * COMMANDE `brain_query` — interroger le savoir CURE a la demande.
 *
 * Pourquoi (2026-07-28) : `retrieveBrainContext(task)` n'etait appele qu'UNE FOIS par run, sur la
 * tache initiale. C'etait un pre-chargement, pas un acces. Un agent qui decouvrait un besoin en cours
 * de route brute-forcait le repo au lieu d'interroger le Brain — alors que la connaissance y est deja
 * curee. Meme mouvement que la lecture seule et `verify` livrees le meme jour : passer d'un contexte
 * pousse a une capacite disponible.
 *
 * Ici, contrairement a `verify`, l'argument du modele est LEGITIME : une recherche a besoin de sa
 * question. Le bornage porte donc sur la FORME (longueur, non-vide) et sur la TAILLE du resultat,
 * jamais sur une liste blanche.
 */

export const BRAIN_QUERY_MAX_CHARS = 500
export const BRAIN_RESULT_CAP = 6_000
export const BRAIN_RESULT_TRUNCATION_MARKER = '\n…[tronqué — suite du savoir non transmise]'

/** Compte des caractères Unicode complets (points de code), jamais des demi-paires UTF-16. */
export function countBrainCharacters(value: string): number {
  let count = 0
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index)
    const nextCodeUnit = value.charCodeAt(index + 1)
    if (
      codeUnit >= 0xd800 &&
      codeUnit <= 0xdbff &&
      nextCodeUnit >= 0xdc00 &&
      nextCodeUnit <= 0xdfff
    ) {
      index += 1
    }
    count += 1
  }
  return count
}

/** Coupe à une frontière Unicode valide sans matérialiser tout le texte dans un tableau. */
function sliceBrainCharacters(value: string, max: number): string {
  if (max <= 0) return ''
  let count = 0
  let end = 0
  for (const character of value) {
    if (count >= max) break
    end += character.length
    count += 1
  }
  return end >= value.length ? value : value.slice(0, end)
}

export type BrainQueryDecision =
  { allowed: true; query: string } | { allowed: false; reason: string }

/**
 * Valide et NORMALISE la question. Une requete vide n'a rien a chercher ; une requete demesuree est
 * tronquee plutot que refusee (le modele n'a pas a deviner une limite pour obtenir une reponse).
 */
export function decideBrainQuery(raw: unknown): BrainQueryDecision {
  if (typeof raw !== 'string') {
    return { allowed: false, reason: 'question manquante ou invalide' }
  }
  const query = raw.replace(/\s+/g, ' ').trim()
  if (!query) return { allowed: false, reason: 'question vide — rien à chercher' }
  return { allowed: true, query: sliceBrainCharacters(query, BRAIN_QUERY_MAX_CHARS) }
}

/**
 * Borne le savoir affiché par la RECHERCHE HUMAINE de la vue Knowledge (`brain-search-envelope.ts`),
 * et elle seule.
 *
 * Les chemins de l'AGENT (`brain_query`, `brain_read`) n'y passent plus depuis le 2026-09-27. Règle
 * posée par l'utilisateur : pas de budget, on récupère le nécessaire. `brain_query` rend une liste
 * de candidates, `brain_read` la note entière, et c'est l'agent qui juge ce qu'il ouvre. Couper ici
 * revenait à lui faire lire le début de ce qu'il avait choisi.
 */
export function capBrainResult(raw: string, cap: number = BRAIN_RESULT_CAP): string {
  const text = raw.trim()
  if (countBrainCharacters(text) <= cap) return text
  return `${sliceBrainCharacters(
    text,
    Math.max(0, cap - countBrainCharacters(BRAIN_RESULT_TRUNCATION_MARKER))
  )}${BRAIN_RESULT_TRUNCATION_MARKER}`
}

/** Réponse rendue à l'agent : jamais une erreur brute de transport. */
export interface BrainQueryOutcome {
  found: boolean
  query: string
  knowledge: string
  status: BrainRetrievalStatus | 'not-requested'
  /** Renseigné quand rien n'est rendu : le serveur est absent, ou le savoir ne couvre pas la question. */
  note?: string
  /** LAQUELLE des causes d'indisponibilité s'est produite — pour ne pas rediagnostiquer à l'aveugle. */
  unavailableReason?: BrainUnavailableReason
}

/**
 * LAQUELLE des causes, pas six hypotheses. `retrieveBrain` sait deja laquelle s'est produite
 * (brain-retrieval.ts) ; sans ce relais la note restait generique et l'agent rediagnostiquait a
 * l'aveugle un serveur parfois SAIN (mesure du 2026-09-23 : `npm run brain:doctor` repondait
 * « CANAL UTILISABLE » pendant que `brain_query` annoncait une panne).
 */
const CAUSES_INDISPONIBLE: Record<BrainUnavailableReason, string> = {
  'no-token':
    "cause exacte : aucun jeton de service lisible, aucun jeton n'a ete lu donc aucune requete n'est partie " +
    "- l'app ne trouve ni la variable AUTOWIN_BRAIN_TOKEN ni le fichier " +
    '%LOCALAPPDATA%\\<dossier du Brain>\\service-token (brain-retrieval.ts, brainServiceToken). ' +
    'Ce jeton est un SECRET : `reload_env` le refuse (il afficherait sa valeur), ne le tente pas. ' +
    'Si le Brain installe vit dans un AUTRE dossier de %LOCALAPPDATA% (ancienne installation ' +
    "d'entreprise, nom de service different), la reparation est le profil local " +
    'entreprise/<nom>/identite.json (brain.dossierLocal et brain.service de cette installation, ' +
    'identite-entreprise.ts), puis `restart_app` ; sinon le geste revient a l’utilisateur : poser ' +
    'AUTOWIN_BRAIN_TOKEN (setx), puis `restart_app`',
  'empty-query': 'cause exacte : la requete etait vide, rien n’a ete envoye',
  'challenge-refused':
    'cause exacte : le serveur est vivant mais a refuse d’ouvrir la session (GET /challenge non-ok)',
  'query-refused':
    'cause exacte : le serveur a refuse la requete (POST /query-secure non-ok hors 503 : jeton rejete ou requete invalide)',
  // 2026-10-22 : depuis que l'index précédent répond pendant qu'une modification de
  // notes est revérifiée (brain_retrieval.py, `_stale_serving_reason`), un 503 ne reste que dans deux
  // cas : la toute première vérification après le démarrage du serveur, ou un index douteux en
  // lui-même (autre version du code, racines, surveillance du corpus en panne).
  reindexing:
    'cause exacte : le serveur Brain est vivant mais n’a pas encore verifie son index depuis son ' +
    'demarrage, ou le juge douteux (POST /query-secure -> 503). Le plus souvent TRANSITOIRE : ne rien ' +
    'reparer, rejouer la question dans quelques minutes ; si le refus dure plus de 10 minutes, ' +
    '`npm run brain:doctor` dit pourquoi',
  timeout:
    'cause exacte : le delai de la requete a expire avant la reponse - le serveur repondait peut-etre, ' +
    'trop lentement',
  network: 'cause exacte : rien n’a repondu (serveur arrete, port ferme ou reseau)',
  'test-mode':
    'neutralisation sous test : ce n’est PAS une panne reelle, aucune reparation n’est attendue ici',
  'foreign-signature':
    'cause exacte : le serveur qui repond sur le port du Brain signe avec un autre jeton que celui ' +
    'd’Autowin - un AUTRE serveur Brain (une autre installation) tient ce port. Aucune question n’est ' +
    'partie et aucun fait n’est en cause : verifie quel processus ecoute sur ce port et quel fichier ' +
    'de jeton il lit (sans jamais recopier sa valeur)'
}

const PANNE_GENERIQUE =
  'service Brain indisponible - ne pas conclure que la reponse est negative. ' +
  "C'est une PANNE a reparer, pas une reponse : relancer la MEME question a l'identique " +
  'ne servira a rien. Diagnostique le serveur Brain (process, port, protocole, journal), ' +
  'repare-le, puis rejoue la question - et ne rends la main sur une autre source ' +
  "qu'apres avoir dit ce que tu as essaye."

function noteIndisponible(reason?: BrainUnavailableReason): string {
  // Ni une neutralisation de test ni une revérification d'index ne sont des pannes : la consigne
  // « diagnostique et répare » ferait dépenser une session sur un serveur sain (2026-10-03).
  if (reason === 'test-mode' || reason === 'reindexing') return CAUSES_INDISPONIBLE[reason]
  if (!reason) return PANNE_GENERIQUE
  return `${CAUSES_INDISPONIBLE[reason]}. ${PANNE_GENERIQUE}`
}

/** Compose la réponse, en distinguant « rien trouvé » d'une panne (l'agent doit pouvoir le dire). */
export function buildBrainOutcome(
  query: string,
  context: string,
  status: BrainRetrievalStatus = context.trim() ? 'found' : 'unavailable',
  unavailableReason?: BrainUnavailableReason
): BrainQueryOutcome {
  // Aucune coupe : la liste de candidates arrive entière (voir `capBrainResult`).
  const knowledge = context.trim()
  const effectiveStatus: BrainRetrievalStatus = knowledge || status !== 'found' ? status : 'empty'
  if (!knowledge) {
    const note =
      effectiveStatus === 'invalid'
        ? unavailableReason === 'foreign-signature'
          ? // 2026-10-19, tour 8ce6230c : la note anonyme ne disait pas qu'un autre serveur
            // tenait le port ; l'agent a reecrit ses faits avant de regarder le serveur.
            `reponse Brain rejetee - ${CAUSES_INDISPONIBLE['foreign-signature']}. ${PANNE_GENERIQUE}`
          : "reponse Brain rejetee : identite ou integrite invalide - aucune connaissance n'a ete utilisee"
        : effectiveStatus === 'empty'
          ? 'aucun savoir cure sur cette question - ne pas conclure que la reponse est negative'
          : // PANNE = TACHE, PAS FIN DE ROUTE (kaizen, saisie ts=1788375174361 :
            // « t'aurais du reparer le brain »). La note disait seulement « ne conclus pas au
            // negatif » : le modele a relance SIX fois la meme question entre 18:57:46 et 19:04:52
            // (traces status=unavailable), puis s'est rabattu sur d'autres sources et a rendu la
            // main. Il a fallu que l'utilisateur ordonne la reparation. La note porte desormais le
            // geste attendu.
            noteIndisponible(unavailableReason)
    return {
      found: false,
      query,
      knowledge: '',
      status: effectiveStatus,
      note,
      ...(unavailableReason ? { unavailableReason } : {})
    }
  }
  return { found: true, query, knowledge, status: 'found' }
}
