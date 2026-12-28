import { REGLAGES_ATTENTES, type ReglagesAttentes } from './reglages-attentes'

/**
 * QUI ON ATTEND, ET EST-CE QUE ÇA AVANCE.
 *
 * Module pur : l'heure est toujours reçue, rien n'est lu ni arrêté ici. Une `Attente` ne contient que
 * des données simples : elle s'écrit en JSON et se relit après un redémarrage.
 *
 * Emploi : `nouvelleAttente`, puis `noterAvancement` à chaque signe reçu, `noterMesure` après chaque
 * sonde, `noterFin` à la mort du processus, et `jugerAttente` toutes les quelques secondes en gardant
 * l'attente rendue. Un regard plus rare que `sautHorlogeMs` passe pour une sortie de veille et remet
 * les compteurs à zéro.
 *
 * Seul `fige` ou `mort` permet d'agir. Tout doute rend `inconnu`.
 */

export type QuiOnAttend = 'commande' | 'modele' | 'outil-app' | 'fichier-reserve' | 'humain'

/** `reprise` : compteurs remis à zéro après un saut d'horloge, pas un vrai avancement. */
export type NatureAvancement =
  'debut' | 'sortie' | 'processeur' | 'disque' | 'processus' | 'reprise'

export interface Avancement {
  a: number
  nature: NatureAvancement
}

export interface ProcessusMesure {
  pid: number
  /** Avec le numéro, l'identité du processus : Windows réattribue les numéros. */
  creeA: number
  nom: string
  processeurMs: number
  octetsLus: number
  octetsEcrits: number
  /** Shell ou tuyau, qui ne fait d'ordinaire qu'attendre un autre programme. */
  relais?: boolean
}

/** Attente voulue, lue dans l'arbre : un sleep, ou un programme qui délègue ailleurs (Docker). */
export interface AttenteReconnue {
  motif: string
  /** Durée annoncée ; `null` quand elle n'est pas lisible. */
  dureeMs: number | null
}

export interface MesureReussie {
  a: number
  /** Les processus vivants de l'arbre ; vide quand tout est mort. */
  processus: ProcessusMesure[]
  connexions: number
  reconnue: AttenteReconnue | null
  /** Ce que la sonde sait ne pas voir : l'immobilité du reste ne prouve alors rien. */
  aveugle?: string
}

export type Mesure = MesureReussie | { a: number; echec: string }

export type CauseDeFin = 'processus-mort' | 'resultat-ecrit'

export interface Attente {
  id: string
  qui: QuiOnAttend
  /** Ce qu'on affiche : commande, modèle, outil, fichier. */
  nom: string
  depuis: number
  dernierAvancement: Avancement
  /** Dernier signe reçu du flux, hors sonde : c'est lui qui décide de sonder. */
  dernierSigne: number
  /** Dernier regard, pour voir l'horloge sauter. */
  vuA: number
  /** `noteA` : ce numéro désignait un processus déjà créé à cet instant. */
  processus?: { pid: number; noteA: number }
  /** Lancée exprès pour durer (serveur) : jamais figée. */
  enArrierePlan?: boolean
  /** Fin de la sortie, pour reconnaître une question posée au clavier. */
  finDeSortie?: string
  /** Dossier du tour, pour lire les scripts lancés par un chemin relatif. */
  dossier?: string
  /** Mesure du dernier avancement : les suivantes s'y comparent, un filet de processeur s'additionne. */
  reference?: MesureReussie
  derniereMesure?: Mesure
  fin?: { a: number; cause: CauseDeFin }
  /** Le modèle a annoncé une nouvelle tentative à cette heure : son silence ne compte qu'après. */
  patienceJusqua?: number
}

export type EtatAttente = 'avance' | 'attente-legitime' | 'inconnu' | 'fige' | 'mort'

export interface VerdictAttente {
  etat: EtatAttente
  motif: string
  /** La même tant que dure le même silence : une action par clé, même si le silence est signalé deux fois. */
  cle: string
  /** L'attente à garder pour le prochain regard. */
  attente: Attente
}

export function nouvelleAttente(
  description: Pick<Attente, 'id' | 'qui' | 'nom' | 'enArrierePlan' | 'dossier'> & { pid?: number },
  maintenant: number
): Attente {
  const { pid, ...reste } = description
  return {
    ...reste,
    depuis: maintenant,
    dernierAvancement: { a: maintenant, nature: 'debut' },
    dernierSigne: maintenant,
    vuA: maintenant,
    ...(pid ? { processus: { pid, noteA: maintenant } } : {})
  }
}

/** Horloge qui recule ou long trou entre deux regards : rien de ce qui précède ne compte comme silence. */
function recaler(attente: Attente, maintenant: number, reglages: ReglagesAttentes): Attente {
  const ecart = maintenant - attente.vuA
  if (ecart >= 0 && ecart <= reglages.sautHorlogeMs) return { ...attente, vuA: maintenant }
  return {
    ...attente,
    depuis: Math.min(attente.depuis, maintenant),
    dernierAvancement: { a: maintenant, nature: 'reprise' },
    dernierSigne: maintenant,
    vuA: maintenant,
    reference: undefined,
    derniereMesure: undefined,
    fin: attente.fin && { ...attente.fin, a: maintenant }
  }
}

const LONGUEUR_FIN_DE_SORTIE = 200

/** Un vrai signe reçu du flux. Un battement qui répète « toujours en cours » n'en est pas un. */
export function noterAvancement(
  attente: Attente,
  maintenant: number,
  sortie?: string,
  patienceMs = 0
): Attente {
  return {
    ...attente,
    dernierAvancement: { a: maintenant, nature: 'sortie' },
    dernierSigne: maintenant,
    vuA: maintenant,
    reference: undefined,
    derniereMesure: undefined,
    patienceJusqua: patienceMs > 0 ? maintenant + patienceMs : undefined,
    ...(sortie
      ? { finDeSortie: ((attente.finDeSortie ?? '') + sortie).slice(-LONGUEUR_FIN_DE_SORTIE) }
      : {})
  }
}

/** Processus sorti, ou résultat déjà écrit sur disque. La première constatation fait foi. */
export function noterFin(attente: Attente, cause: CauseDeFin, maintenant: number): Attente {
  return attente.fin ? attente : { ...attente, fin: { a: maintenant, cause } }
}

const identite = (p: ProcessusMesure): string => `${p.pid}@${p.creeA}`

/**
 * Un `bash` ou un `cat` de Git Bash qui attend consomme quand même, sans fin : jusqu'à 75 ms en 30 s
 * mesurées pour un arbre. Cumulé, ce filet ferait passer une commande figée pour un travail.
 */
const REPOS_D_UN_RELAIS = 0.01

function avancementEntre(
  avant: MesureReussie,
  apres: MesureReussie,
  reglages: ReglagesAttentes
): NatureAvancement | undefined {
  const anciens = new Map(avant.processus.map((p) => [identite(p), p]))
  if (
    anciens.size !== apres.processus.length ||
    apres.processus.some((p) => !anciens.has(identite(p)))
  ) {
    return 'processus'
  }
  let processeurMs = 0
  let octets = 0
  const reposDUnRelaisMs = (apres.a - avant.a) * REPOS_D_UN_RELAIS
  for (const p of apres.processus) {
    const ancien = anciens.get(identite(p))!
    const consommeMs = p.processeurMs - ancien.processeurMs
    if (!p.relais || consommeMs > reposDUnRelaisMs) processeurMs += consommeMs
    octets += p.octetsLus - ancien.octetsLus + (p.octetsEcrits - ancien.octetsEcrits)
  }
  if (octets > 0) return 'disque'
  return processeurMs >= reglages.processeurNegligeableMs ? 'processeur' : undefined
}

export function noterMesure(
  attente: Attente,
  mesure: Mesure,
  reglages: ReglagesAttentes = REGLAGES_ATTENTES
): Attente {
  // Partie avant le dernier signe du flux, elle décrit un silence qui n'existe plus.
  if (mesure.a < attente.dernierSigne) return attente
  if ('echec' in mesure) return { ...attente, derniereMesure: mesure }
  if (mesure.processus.length === 0) {
    return noterFin({ ...attente, derniereMesure: mesure }, 'processus-mort', mesure.a)
  }
  const { reference } = attente
  const nature = reference && avancementEntre(reference, mesure, reglages)
  // Une commande peut attendre son tour derrière une autre : son silence part de son vrai départ, la
  // naissance de son dernier programme, pas de la demande.
  const depart = Math.min(mesure.a, Math.max(...mesure.processus.map((p) => p.creeA)))
  return {
    ...attente,
    derniereMesure: mesure,
    reference: reference && !nature ? reference : mesure,
    ...(nature
      ? { dernierAvancement: { a: mesure.a, nature } }
      : depart > attente.dernierAvancement.a
        ? { dernierAvancement: { a: depart, nature: 'debut' } }
        : {})
  }
}

/** La sonde ne sert qu'à une commande suivie, muette depuis assez longtemps, et pas à chaque regard. */
export function fautIlSonder(
  attente: Attente,
  maintenant: number,
  reglages: ReglagesAttentes = REGLAGES_ATTENTES
): boolean {
  return (
    attente.qui === 'commande' &&
    attente.processus !== undefined &&
    !attente.enArrierePlan &&
    !attente.fin &&
    maintenant - attente.dernierSigne >= reglages.silenceAvantSondeMs &&
    (!attente.derniereMesure || maintenant - attente.derniereMesure.a >= reglages.intervalleSondeMs)
  )
}

/** Dernière ligne laissée ouverte sur une question : « Continuer ? [o/N] », « Password: ». */
const QUESTION_AU_CLAVIER =
  /(?:\?|\[[^\]\n]{1,12}\]|\([yon]\/[yon]\)|(?:password|passphrase|mot de passe|username)[^\n]{0,80}:)[ \t]*$/iu

function jugerCommande(
  attente: Attente,
  maintenant: number,
  reglages: ReglagesAttentes
): [EtatAttente, string] {
  if (attente.enArrierePlan) return ['attente-legitime', 'lancée en tâche de fond']
  const silence = maintenant - attente.dernierAvancement.a
  if (silence < reglages.silenceAvantSondeMs) return ['avance', 'signe récent']

  const mesure = attente.derniereMesure
  const fraiche = mesure && maintenant - mesure.a <= reglages.mesurePerimeeMs
  if (fraiche && !('echec' in mesure)) {
    const { reconnue, connexions } = mesure
    if (
      reconnue &&
      (reconnue.dureeMs === null || silence < reconnue.dureeMs + reglages.commandeFigeeMs)
    ) {
      return ['attente-legitime', reconnue.motif]
    }
    if (connexions > 0) return ['attente-legitime', 'connexion réseau ouverte']
  }
  if (silence < reglages.commandeFigeeMs) return ['avance', 'silence encore sous le seuil']
  if (!attente.processus) return ['inconnu', 'aucun processus à observer']
  if (!mesure || !fraiche) return ['inconnu', 'aucune mesure récente']
  if ('echec' in mesure) return ['inconnu', `sonde en échec : ${mesure.echec}`]
  if (mesure.aveugle) return ['inconnu', mesure.aveugle]
  if (!attente.reference || mesure.a - attente.reference.a < reglages.fenetreMesureMs) {
    return ['inconnu', 'pas encore assez de mesures']
  }
  return QUESTION_AU_CLAVIER.test(attente.finDeSortie ?? '')
    ? ['fige', 'attend une saisie au clavier']
    : ['fige', 'ni sortie, ni processeur, ni disque']
}

function juger(
  attente: Attente,
  maintenant: number,
  reglages: ReglagesAttentes
): [EtatAttente, string] {
  if (attente.qui === 'humain') return ['attente-legitime', 'attend une réponse humaine']
  if (attente.fin) {
    const quoi =
      attente.fin.cause === 'processus-mort' ? 'processus terminé' : 'résultat déjà écrit'
    // Une sortie encore en route après la fin repousse la clôture.
    const calme = maintenant - Math.max(attente.fin.a, attente.dernierSigne)
    return calme >= reglages.processusMortMs
      ? ['mort', quoi]
      : ['attente-legitime', `${quoi}, dernière sortie attendue`]
  }
  if (attente.qui === 'fichier-reserve') return ['attente-legitime', 'attend un fichier réservé']
  if (attente.qui === 'commande') return jugerCommande(attente, maintenant, reglages)

  const silence = maintenant - attente.dernierAvancement.a
  if (attente.qui === 'modele') {
    const { patienceJusqua = 0 } = attente
    if (maintenant < patienceJusqua) return ['attente-legitime', 'nouvelle tentative annoncée']
    return Math.min(silence, maintenant - patienceJusqua) < reglages.modeleMuetMs
      ? ['avance', 'silence encore sous le seuil']
      : ['fige', 'modèle muet']
  }
  // Un outil de l'app n'a pas de processus à lui : son silence ne prouve rien.
  return silence < reglages.commandeFigeeMs
    ? ['avance', 'silence encore sous le seuil']
    : ['inconnu', "outil de l'app sans signe d'avancement"]
}

export function jugerAttente(
  attente: Attente,
  maintenant: number,
  reglages: ReglagesAttentes = REGLAGES_ATTENTES
): VerdictAttente {
  const aJour = recaler(attente, maintenant, reglages)
  const [etat, motif] = juger(aJour, maintenant, reglages)
  return { etat, motif, cle: `${aJour.id}@${aJour.dernierAvancement.a}`, attente: aJour }
}
