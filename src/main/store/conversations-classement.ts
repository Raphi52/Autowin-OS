import type { Conversation } from './conversations'
import type { IndexVoisinage } from './voisinage'
import { memeFamille } from './synonymes'
import { replier } from '../../shared/mots'

/** Un passage d'une conversation qui porte le terme cherche, avec de quoi le situer. */
export interface ConversationExtrait {
  role: string
  ts: number
  extrait: string
}

/** Une conversation qui porte le terme, et les passages qui le portent. */
export interface ConversationRecherche {
  id: string
  title: string
  provider: string
  /**
   * Dossier de travail, quand la conversation en a un.
   *
   * Expose parce qu'un appelant doit pouvoir refuser de franchir cette frontiere : sans lui, le
   * rappel injecte pouvait porter un extrait du projet A dans le prompt du projet B.
   */
  projectPath?: string
  updatedAt: number
  messageCount: number
  extraits: ConversationExtrait[]
  /**
   * Densité de pertinence du meilleur message de la conversation (voir `search`).
   *
   * EXPOSE le 2026-09-09. Il etait calcule, servait au tri, puis etait JETE au retour
   * (`{ score: _score, ...reste }`). Un appelant ne pouvait donc pas distinguer « la meilleure
   * correspondance du corpus » d'une correspondance FORTE : `search` rend toujours ses trois
   * premieres, meme quand elles ne ressemblent a rien.
   *
   * Mesure qui l'a impose : le rappel injecte se declenchait sur 80,6 % des tours pour une
   * precision de 13,4 %, parce qu'il filtrait sur la LONGUEUR de la demande -- un indice sans
   * rapport avec la ressemblance. La precision etait PLATE (14 %) de 250 a 1000 caracteres, donc
   * aucun reglage de ce seuil ne pouvait aider. Le seul discriminant disponible etait ce score,
   * et il n'etait pas visible.
   *
   * Echelle : ce n'est pas une probabilite. C'est un poids de mots rares divise par la racine de
   * la longueur du message (plafonnee a 564). Il ne se compare qu'a lui-meme, d'ou la necessite de
   * calibrer tout plancher sur le corpus reel plutot que de choisir un chiffre rond.
   */
  score: number
}

/** Les mots de la demande, et ceux qu'on y ajoute pour rattraper une autre formulation. */
export interface MotsDeRecherche {
  /** Ce que l'utilisateur a REELLEMENT ecrit. */
  demandes: string[]
  /** Ce qu'on ajoute : familles connues et voisinage appris. Moins sur, donc moins lourd. */
  elargis: string[]
}

// Six lettres gardent les variantes (« notifier », « notification »). C'est la rareté du mot
// réellement rencontré qui départage les collisions (« conversion », « conversation »).
const SEUIL_RACINE = 6
export function racine(mot: string): string {
  return mot.length > SEUIL_RACINE ? mot.slice(0, SEUIL_RACINE) : mot
}

export function motsCherchables(
  entiers: readonly string[],
  voisinage: IndexVoisinage
): MotsDeRecherche {
  // Consulter les familles sur le mot entier avant de tronquer les racines.
  const termes = entiers.slice(0, 12)
  const demandes = [...new Set(termes.map(racine))]
  const vus = new Set(demandes)
  const elargis: string[] = []
  for (const mot of termes) {
    // Deux voisins par racine, au-delà l'élargissement pèse plus que la demande.
    for (const proche of [...memeFamille(mot), ...voisinage.voisins(racine(mot)).slice(0, 2)]) {
      const rac = racine(proche)
      if (vus.has(rac)) continue
      vus.add(rac)
      elargis.push(rac)
    }
  }
  return { demandes, elargis: elargis.slice(0, 12) }
}

export function motCorrespondant(motsJoints: string, racineCherchee: string): string | undefined {
  let debut: number
  if (motsJoints.startsWith(racineCherchee)) debut = 0
  else {
    const apresEspace = motsJoints.indexOf(` ${racineCherchee}`)
    if (apresEspace < 0) return undefined
    debut = apresEspace + 1
  }
  const fin = motsJoints.indexOf(' ', debut)
  const mot = motsJoints.slice(debut, fin < 0 ? undefined : fin)
  return mot === '' ? undefined : mot
}

// Un mot demandé vaut trois mots ajoutés. Au-delà du troisième quartile mesuré (564 caractères),
// la longueur du code ou d'une explication ne doit plus étouffer un terme rare.
const POIDS_DEMANDE = 3
const PLAFOND_LONGUEUR = 564
const COUVERTURE_REPOSEE = 0.9
const MOTS_MIN_DEMANDE_REPOSEE = 4

interface Correspondance {
  position: number
  score: number
  /** Un bit par racine demandée, seulement si le même message en couvre au moins 90 %. */
  masque: number
}

export function evaluerMessage(
  contenu: string,
  motsJoints: string,
  { demandes, elargis }: MotsDeRecherche,
  index: IndexVoisinage
): Correspondance | undefined {
  const replie = replier(contenu)
  let premierePosition = -1
  let motsIci = 0
  const peser = (racineCherchee: string, poids: number): boolean => {
    const trouve = motCorrespondant(motsJoints, racineCherchee)
    if (!trouve) return false
    const position = replie.indexOf(racineCherchee)
    motsIci += poids * index.rarete(racine(trouve)) * index.rarete(trouve)
    if (position >= 0 && (premierePosition < 0 || position < premierePosition)) {
      premierePosition = position
    }
    return true
  }
  let masque = 0
  let couverts = 0
  for (const [i, mot] of demandes.entries()) {
    if (!peser(mot, POIDS_DEMANDE)) continue
    masque |= 1 << i
    couverts += 1
  }
  for (const mot of elargis) peser(mot, 1)
  if (premierePosition < 0) return undefined
  return {
    position: premierePosition,
    score: motsIci / Math.sqrt(Math.max(60, Math.min(contenu.length, PLAFOND_LONGUEUR))),
    masque: couverts / demandes.length >= COUVERTURE_REPOSEE ? masque : 0
  }
}

// Les mots d'adresse sont souvent courts et placés au début. Le gain de position s'arrête à
// cinq pour éviter de favoriser le dernier mot d'une formule telle que « dans le projet ».
// En tête, seul un mot qui se distingue par la rareté puis la longueur reçoit le bonus.
function choisirPorteur(entiers: readonly string[], index: IndexVoisinage): string {
  const POSITION_UTILE = 5
  const BONUS_TETE = 3
  const teteEstSujet =
    entiers.length > 1 &&
    entiers[0].length >= 5 &&
    entiers
      .slice(1)
      .every(
        (m) =>
          index.rarete(m) < index.rarete(entiers[0]) ||
          (index.rarete(m) === index.rarete(entiers[0]) && m.length < entiers[0].length)
      )
  const porteurScore = (mot: string, position: number): number =>
    index.rarete(mot) *
    (mot.length +
      (position === 0 && teteEstSujet ? BONUS_TETE : Math.min(position, POSITION_UTILE)))
  let porteur = entiers[0]
  let meilleurPorteur = -1
  for (const [position, mot] of entiers.entries()) {
    const score = porteurScore(mot, position)
    if (score >= meilleurPorteur) {
      meilleurPorteur = score
      porteur = mot
    }
  }
  return porteur
}

const OCCURRENCES_UTILES = 3

/** La forme exacte vaut trois occurrences en plus. Le comptage s'arrête dès la troisième,
 * même si une forme exacte pourrait encore apparaître plus loin. */
function* poidsDuPorteur(
  conversation: Conversation | undefined,
  porteur: string,
  motEntier: RegExp,
  cadence: { arret(): boolean }
): Generator<void, number, void> {
  if (!conversation) return 0
  let n = 0
  let exact = false
  for (const message of conversation.messages) {
    // Une seule lecture : un message archivé relit son texte dans la base à chaque accès.
    const contenu = message.content
    if (typeof contenu !== 'string') continue
    if (cadence.arret()) yield
    const texte = replier(contenu)
    if (!exact && motEntier.test(texte)) exact = true
    let i = texte.indexOf(porteur)
    while (i !== -1) {
      n += 1
      if (n >= OCCURRENCES_UTILES) return n + (exact ? OCCURRENCES_UTILES : 0)
      i = texte.indexOf(porteur, i + porteur.length)
    }
  }
  return n + (exact ? OCCURRENCES_UTILES : 0)
}

/** Les critères intermédiaires ne font jamais partie des résultats publics. */
export interface Candidat {
  resultat: ConversationRecherche
  masques: number[]
}

function prioriserDemandesReposees(
  candidats: Candidat[],
  demandes: string[],
  porteur: string
): Candidat[] {
  // Reprendre une demande prime sur la répétition du sujet, à condition que le message
  // lui-même cite le mot porteur. Sinon deux questions sur des sujets distincts se confondent.
  const rang = demandes.indexOf(racine(porteur))
  if (demandes.length < MOTS_MIN_DEMANDE_REPOSEE || rang < 0) return candidats
  const bit = 1 << rang
  const reposees: Candidat[] = []
  const autres: Candidat[] = []
  for (const candidat of candidats) {
    if (candidat.masques.some((masque) => (masque & bit) !== 0)) reposees.push(candidat)
    else autres.push(candidat)
  }
  return reposees.sort((a, b) => b.resultat.score - a.resultat.score).concat(autres)
}

// La profondeur limite les relectures des requêtes vagues. À 50, une partie des bons
// résultats échappait au second tri avant même de pouvoir y être départagée.
const PROFONDEUR_RECLASSEMENT = 400

export function* classer(
  trouvees: Candidat[],
  entiers: readonly string[],
  demandes: string[],
  index: IndexVoisinage,
  fils: readonly Conversation[],
  cadence: { arret(): boolean },
  limite: number
): Generator<void, ConversationRecherche[], void> {
  // Chaque tri est stable. À poids égal, le meilleur message puis la récence départagent les fils.
  trouvees.sort(
    (a, b) => b.resultat.score - a.resultat.score || b.resultat.updatedAt - a.resultat.updatedAt
  )
  const porteur = choisirPorteur(entiers, index)
  const motEntier = new RegExp(`(^|[^a-z0-9_.:-])${porteur}([^a-z0-9_.:-]|$)`, 'u')
  // L'extrait peut être tronqué. Utiliser le texte complet sans rouvrir l'archive par get().
  const parId = new Map(fils.map((fil) => [fil.id, fil]))
  const marques: Array<{ candidat: Candidat; poids: number }> = []
  for (const candidat of trouvees.slice(0, PROFONDEUR_RECLASSEMENT)) {
    const fil = parId.get(candidat.resultat.id)
    const poids = yield* poidsDuPorteur(fil, porteur, motEntier, cadence)
    marques.push({ candidat, poids })
  }
  const ordre = marques.sort((a, b) => b.poids - a.poids).map(({ candidat }) => candidat)
  return prioriserDemandesReposees(ordre, demandes, porteur)
    .slice(0, limite)
    .map(({ resultat }) => resultat)
}
