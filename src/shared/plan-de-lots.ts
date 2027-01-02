import { lireBrancheDuLot } from './branche-de-lot'
import { alertesDeDecoupage } from './plan-de-lots-decoupage'
import { MOTIF_APRES_MAX, MOTIF_APRES_MIN } from './plan-de-lots-enchainement'
import {
  type PlanDeLots,
  type LotDuPlan,
  type PlanLu,
  type LotLu,
  type LecturePlan,
  type PlanDansLaListe,
  type StatutDuPlan,
  type DecisionDuPlan,
  LIBELLE_STATUT,
  libelleDuStatut,
  LIBELLE_ETAT,
  prerequisDe,
  normaliserChemin,
  CONTEXTE_MIN,
  CONTEXTE_MAX,
  CRITERE_MIN,
  CRITERE_MAX,
  FICHIERS_MAX,
  DEMANDE_MAX,
  TITRE_MAX,
  DECISION_MAX,
  DECISIONS_MAX,
  LOTS_MAX,
  PARALLELE_MAX,
  PARALLELE_DEFAUT_AVANT,
  TOURS_PAR_LOT_AVANT
} from './plan-de-lots-contrats'
import { bilanDuPlan } from './plan-de-lots-messages'
import { refusARappeler, statutApresLancements } from './plan-de-lots-transitions'

/** Point d’entrée historique. Seuls le dépôt, la lecture et l’édition de la composition du plan vivent ici. */
export {
  LOTS_MAX,
  PARALLELE_MAX,
  paralleleRelu,
  DEMANDE_MAX,
  FICHIERS_MAX,
  CONTEXTE_MIN,
  CONTEXTE_MAX,
  DECISIONS_MAX,
  DECISION_MAX,
  COMPTE_RENDU_MAX,
  TITRE_MAX,
  CRITERE_MIN,
  CRITERE_MAX,
  MOTIF_MAX,
  RENVOIS_MAX,
  type EtatDuLot,
  type StatutDuPlan,
  type LotDuPlan,
  type JugementFinal,
  type PlanDeLots,
  type DecisionDuPlan,
  type LotLu,
  type PlanLu,
  type LecturePlan,
  LIBELLE_STATUT,
  LIBELLE_SUSPENDU_CONNEXION,
  libelleDuStatut,
  termineSansRelecture,
  libelleEtat,
  normaliserChemin,
  type IssueDuTour,
  type ActiviteDeRun,
  type VuePlanDeLots,
  type GestePlanDeLots,
  type SelectionAPlanifier,
  type ReponsePlansDeLots,
  type PlanDansLaListe
} from './plan-de-lots-contrats'
export {
  reponseVisible,
  MARQUEUR_ATTENTE_CHEF,
  fichiersBloquesParLaBase,
  raisonDAttenteDePublication,
  issueSelonLaReponse,
  butDuPlan,
  ECART_MAX,
  planAvecMaquette
} from './plan-de-lots-preuves'
export {
  type BilanDuPlan,
  bilanDuPlan,
  ENTETE_CONTEXTE_COMMUN,
  ENTETE_DEFAUTS_DU_JUGE,
  promptDuLot,
  estUnMessageDuPlan,
  raisonDuTableau,
  lotSelonSaDemande,
  compteRenduDuLot,
  messageDeDecision,
  suiteDeLOrdreAuLot,
  messageDeDemandeDeCommit,
  promptDeReveil
} from './plan-de-lots-messages'
export {
  lotsAPartir,
  type AttenteDuLot,
  attenteDuLot,
  marquerLance,
  noterTourDuLot,
  jugementFinalAttendu,
  noterFinDeTour,
  marquerEchec,
  noterDemandeDeCommit,
  noterTourDuChef,
  suivreLesPublications,
  interrompreAuDemarrage,
  RAISON_PAUSE_ABANDONNEE,
  adopterLotRepris,
  noterRepriseEnFile,
  repriseAbandonnee,
  lotRelancable,
  reprendreApresRedemarrage,
  reprendrePlan,
  reprendreLotEnAttente,
  relancerLot,
  reparerLot,
  validerLot,
  clorePlan,
  relectureEnEchec,
  renoncerALaRelecture,
  refaireLaRelecture,
  refuserLot,
  statutApresLancements
} from './plan-de-lots-transitions'

/** Un nom de modèle (« sonnet », « claude-haiku-4-5 »…) : lettres, chiffres, points et tirets. */
const NOM_DE_MODELE = /^[a-z0-9][a-z0-9.-]{1,59}$/i

type Refus = { ok: false; erreur: string }
const refus = (erreur: string): Refus => ({ ok: false, erreur })

/**
 * UNE CONSIGNE DE PLAN QUI FAIT CRÉER UNE COPIE GIT. Chaque lot travaille déjà dans sa propre copie,
 * que l'app ouvre, fait entrer dans le main local de son dépôt en fin de tour, puis retire. Relevé du
 * 18/11 : deux plans ont écrit « travaille dans TA copie (git worktree add D:\…-lot<N> main) » ; une
 * soixantaine de copies en double sont restées à la racine du disque, que rien ne range.
 */
const CREE_UNE_COPIE_GIT = /\bworktree\s+add\b/i
const faitCreerUneCopieGit = (texte: string): boolean => CREE_UNE_COPIE_GIT.test(texte)
const REFUS_COPIE_EN_DOUBLE =
  '« git worktree add » — chaque lot travaille déjà dans sa propre copie du dépôt, que l’app ouvre, fait entrer dans main en fin de tour, puis retire. Une copie de plus, créée à la main, resterait sur le disque après le lot. Retire cette consigne : le lot travaille là où l’app le pose.'

function lireSource(brut: unknown, nom: string): { ok: true; source: unknown } | Refus {
  if (typeof brut !== 'string') return { ok: true, source: brut }
  try {
    return { ok: true, source: JSON.parse(brut) }
  } catch (e) {
    return refus(`${nom} en JSON illisible (${(e as Error).message}).`)
  }
}

function lireEntete(
  brut: unknown
): { ok: true; plan: Record<string, unknown>; lots: unknown[] } | Refus {
  if (brut === undefined || brut === null) return refus('plan absent : rien à lancer.')
  const lu = lireSource(brut, 'plan')
  if (!lu.ok) return lu
  const { source } = lu
  if (!source || typeof source !== 'object' || Array.isArray(source))
    return refus('plan : objet attendu, avec une liste « lots ».')
  const plan = source as Record<string, unknown>
  if (plan.lots === undefined)
    return refus('lots absents : le plan doit porter une liste « lots ».')
  if (!Array.isArray(plan.lots)) return refus('lots : liste attendue.')
  const n = plan.lots.length
  if (n === 0) return refus('plan vide : aucun lot.')
  if (n === 1) return refus('un seul lot : pas besoin de chef, lance-le directement dans un fil.')
  if (n > LOTS_MAX)
    return refus(`${n} lots : ${LOTS_MAX} lots au plus, regroupe-les en lots plus gros.`)
  if (plan.titre !== undefined && (typeof plan.titre !== 'string' || !plan.titre.trim()))
    return refus('titre du plan : texte attendu.')
  return { ok: true, plan, lots: plan.lots }
}

/**
 * Lecture STRICTE du plan déposé par l'agent du chef. Rien n'est deviné : un plan mal formé est
 * refusé en entier, avec le lot et le champ fautifs nommés. Seul le parallélisme trop grand est
 * ramené à la borne — et la carte d'accord le dit.
 */
export function lirePlanDeLots(brut: unknown, copiesSeparees = false): LecturePlan {
  const entete = lireEntete(brut)
  if (!entete.ok) return entete
  const { plan, lots: bruts } = entete
  const n = bruts.length
  const lus = lireLots(bruts, 1, n)
  if (!lus.ok) return lus
  const lots = lus.lots
  // « avant » ne vaut qu'à l'ajout (`lireAvant`) : ignoré ici, le lot visé partirait sans attendre.
  const avecAvant = bruts.findIndex((l) => !!l && typeof l === 'object' && 'avant' in l)
  if (avecAvant >= 0)
    return refus(
      `lot ${avecAvant + 1} : « avant » ne sert qu’à l’ajout de lots ; au dépôt, mets « apres » sur le lot qui doit attendre.`
    )
  const cycle = refusDeCycle(lots.map((l) => l.apres))
  if (cycle) return refus(cycle)

  const avertissements: string[] = []
  const commun = lireContexte(plan.contexte, avertissements)
  if (!commun.ok) return commun
  const { contexte } = commun
  const limites = lireLimites(plan, avertissements)
  if (!limites.ok) return limites
  const { parallele } = limites
  if (!copiesSeparees) avertirDesConflits(lots, avertissements)
  avertissements.push(...alertesDeDecoupage(lots.map((l, i) => ({ ...l, rang: i + 1 }))))
  const titre =
    typeof plan.titre === 'string' ? plan.titre.trim().slice(0, TITRE_MAX) : `Plan de ${n} lots`
  return {
    ok: true,
    plan: { titre, parallele, ...(contexte ? { contexte } : {}), lots },
    avertissements
  }
}

function lireContexte(
  valeur: unknown,
  avertissements: string[]
): { ok: true; contexte?: string } | Refus {
  let contexte: string | undefined
  if (valeur !== undefined) {
    if (typeof valeur !== 'string') return refus('contexte : texte attendu.')
    const c = valeur.trim()
    if (c.length < CONTEXTE_MIN)
      return refus(
        `contexte de ${c.length} caractères : ${CONTEXTE_MIN} au moins — le but d’ensemble, les décisions et contraintes déjà prises, comment les lots s’emboîtent. Le fil d’un lot ne sait rien d’autre que sa demande et ce contexte.`
      )
    if (c.length > CONTEXTE_MAX)
      return refus(`contexte de ${c.length} caractères : ${CONTEXTE_MAX} au plus.`)
    if (faitCreerUneCopieGit(c)) return refus(`contexte : ${REFUS_COPIE_EN_DOUBLE}`)
    contexte = c
  } else
    avertissements.push(
      'aucun « contexte » commun : chaque lot ne saura que sa demande (but d’ensemble, décisions, contraintes).'
    )
  return { ok: true, contexte }
}

function lireLimites(
  plan: Record<string, unknown>,
  avertissements: string[]
): { ok: true; parallele: number } | Refus {
  let parallele = PARALLELE_MAX
  if (plan.parallele !== undefined) {
    const p = plan.parallele
    if (typeof p !== 'number' || !Number.isInteger(p) || p < 1)
      return refus(`parallélisme « ${String(p)} » : entier de 1 à ${PARALLELE_MAX} attendu.`)
    if (p > PARALLELE_MAX) avertissements.push(`parallélisme ${p} ramené à ${PARALLELE_MAX}.`)
    parallele = Math.min(p, PARALLELE_MAX)
  }
  // Un chef qui a appris l'ancien champ l'envoie encore : le plan part, et le chef sait qu'il n'en
  // tient pas compte.
  if (plan.plafondTours !== undefined)
    avertissements.push('« plafondTours » ignoré : un plan n’a plus de plafond de tours.')
  return { ok: true, parallele }
}

function fichierCommun(a: LotLu | LotDuPlan, b: LotLu | LotDuPlan): string | undefined {
  if (a.branche || b.branche) return undefined
  return a.fichiers.find((f) => b.fichiers.some((g) => normaliserChemin(g) === normaliserChemin(f)))
}

function avertirDesConflits(lots: LotLu[], avertissements: string[]): void {
  // Même règle que `lotsAPartir` : un lot à branche écrit dans SA copie, il ne fait attendre personne.
  for (let i = 0; i < lots.length; i++)
    for (let j = i + 1; j < lots.length; j++) {
      const commun = fichierCommun(lots[i], lots[j])
      if (commun !== undefined)
        avertissements.push(
          `les lots ${i + 1} et ${j + 1} annoncent le même fichier (${commun}) : ils passeront l’un après l’autre.`
        )
    }
}

/** `motifApres` : quel résultat le lot attend. Trop court, il ne le dit pas. */
function lireMotifApres(
  l: Record<string, unknown>,
  rang: number
): { ok: true; motifApres?: string } | Refus {
  if (l.motifApres === undefined) return { ok: true }
  const motif = typeof l.motifApres === 'string' ? l.motifApres.trim().replace(/\s+/g, ' ') : ''
  if (motif.length < MOTIF_APRES_MIN || motif.length > MOTIF_APRES_MAX)
    return refus(
      `lot ${rang} : motifApres — ${MOTIF_APRES_MIN} à ${MOTIF_APRES_MAX} caractères : ce que ce lot prend au résultat du lot attendu.`
    )
  return { ok: true, motifApres: motif }
}

/**
 * Le premier cycle de dépendances, commencé au plus petit rang qu'il traverse, ou `undefined`.
 * `apresParRang[i]` : les prérequis du lot `i + 1`, déjà bornés aux rangs existants.
 */
function premierCycle(apresParRang: readonly (readonly number[])[]): number[] | undefined {
  const etat = new Map<number, 'ouvert' | 'clos'>()
  const pile: number[] = []
  const visiter = (rang: number): number[] | undefined => {
    etat.set(rang, 'ouvert')
    pile.push(rang)
    for (const r of apresParRang[rang - 1] ?? []) {
      if (etat.get(r) === 'ouvert') return pile.slice(pile.indexOf(r))
      if (!etat.has(r)) {
        const cycle = visiter(r)
        if (cycle) return cycle
      }
    }
    pile.pop()
    etat.set(rang, 'clos')
    return undefined
  }
  for (let rang = 1; rang <= apresParRang.length; rang++) {
    if (etat.has(rang)) continue
    const cycle = visiter(rang)
    if (!cycle) continue
    const debut = cycle.indexOf(Math.min(...cycle))
    return [...cycle.slice(debut), ...cycle.slice(0, debut)]
  }
  return undefined
}

/** Le refus nommant le premier cycle de dépendances, ou `undefined`. */
function refusDeCycle(apresParRang: readonly (readonly number[])[]): string | undefined {
  const cycle = premierCycle(apresParRang)
  if (!cycle) return undefined
  const chaine = cycle
    .map((r, i) => `${i === 0 ? `${r} attend` : 'qui attend'} ${cycle[(i + 1) % cycle.length]}`)
    .join(', ')
  return `lot ${cycle[0]} : apres crée un cycle (${chaine}) : ces lots s’attendraient sans fin.`
}

/**
 * Lecture STRICTE de lots bruts, numérotés à partir de `premierRang` dans un plan qui en comptera
 * `total` : au dépôt (rang 1), et à l'ajout en route (`ajouterLots`), où « apres » peut
 * viser un lot déjà présent.
 */
function lireLots(
  bruts: readonly unknown[],
  premierRang: number,
  total: number
): { ok: true; lots: LotLu[] } | { ok: false; erreur: string } {
  const lots: LotLu[] = []
  for (let i = 0; i < bruts.length; i++) {
    const rang = premierRang + i
    const lu = lireLot(bruts[i], rang, total)
    if (!lu.ok) return lu
    lots.push(lu.lot)
  }
  return { ok: true, lots }
}

function lireFichiers(
  l: Record<string, unknown>,
  rang: number
): { ok: true; fichiers: string[] } | Refus {
  let fichiers: string[] = []
  if (l.fichiers !== undefined) {
    if (!Array.isArray(l.fichiers) || l.fichiers.some((f) => typeof f !== 'string' || !f.trim()))
      return refus(`lot ${rang} : fichiers — liste de chemins non vides attendue.`)
    if (l.fichiers.length > FICHIERS_MAX)
      return refus(`lot ${rang} : ${l.fichiers.length} fichiers, ${FICHIERS_MAX} au plus.`)
    fichiers = (l.fichiers as string[]).map((f) => f.trim())
  }
  return { ok: true, fichiers }
}

function lirePrerequis(
  l: Record<string, unknown>,
  rang: number,
  total: number
): { ok: true; apres: number[] } | Refus {
  // Une clé accentuée serait ignorée en silence : les lots partiraient sans attendre.
  if ('après' in l) return refus(`lot ${rang} : « après » — écris la clé sans accent : « apres ».`)
  let apres: number[] = []
  if (l.apres !== undefined) {
    if (!Array.isArray(l.apres) || l.apres.some((r) => !Number.isInteger(r)))
      return refus(`lot ${rang} : apres — liste de numéros de lots attendue (ex. [1, 2]).`)
    for (const r of l.apres as number[]) {
      if (r === rang) return refus(`lot ${rang} : apres — un lot ne peut pas s’attendre lui-même.`)
      if (r < 1 || r > total)
        return refus(`lot ${rang} : apres — le lot ${r} n’existe pas (le plan a ${total} lots).`)
    }
    apres = [...new Set(l.apres as number[])].sort((a, b) => a - b)
  }
  return { ok: true, apres }
}

function lireCritere(
  l: Record<string, unknown>,
  rang: number,
  demande: string
): { ok: true; critere: string } | Refus {
  // Un lot sans critère se jugeait sur sa seule demande : « tests verts » suffisait, même quand
  // l'ensemble restait sous le but du plan.
  if (typeof l.critere !== 'string' || !l.critere.trim())
    return refus(
      `lot ${rang} : critere vide — indique ce que l’utilisateur constatera et comment le vérifier (un écran comparé à l’original, un parcours joué, une commande et son résultat).`
    )
  const critere = l.critere.trim().replace(/\s+/g, ' ')
  if (critere.length < CRITERE_MIN)
    return refus(
      `lot ${rang} : critere de ${critere.length} caractères, ${CRITERE_MIN} au moins — « ça marche » ne se vérifie pas : dis ce qui se constate et comment.`
    )
  if (critere.length > CRITERE_MAX)
    return refus(`lot ${rang} : critere de ${critere.length} caractères, ${CRITERE_MAX} au plus.`)
  if (faitCreerUneCopieGit(demande) || faitCreerUneCopieGit(critere))
    return refus(`lot ${rang} : ${REFUS_COPIE_EN_DOUBLE}`)
  return { ok: true, critere }
}

function lireLot(brutLot: unknown, rang: number, total: number): { ok: true; lot: LotLu } | Refus {
  if (!brutLot || typeof brutLot !== 'object' || Array.isArray(brutLot))
    return refus(`lot ${rang} : objet attendu ({ titre, demande, fichiers }).`)
  const l = brutLot as Record<string, unknown>
  if (typeof l.demande !== 'string' || !l.demande.trim())
    return refus(`lot ${rang} : demande vide — le message que recevra son fil est obligatoire.`)
  const demande = l.demande.trim()
  if (demande.length > DEMANDE_MAX)
    return refus(`lot ${rang} : demande de ${demande.length} caractères, ${DEMANDE_MAX} au plus.`)
  if (l.titre !== undefined && (typeof l.titre !== 'string' || !l.titre.trim()))
    return refus(`lot ${rang} : titre — texte attendu.`)
  const chemins = lireFichiers(l, rang)
  if (!chemins.ok) return chemins
  const liens = lirePrerequis(l, rang, total)
  if (!liens.ok) return liens
  const attente = lireMotifApres(l, rang)
  if (!attente.ok) return attente
  const reception = lireCritere(l, rang, demande)
  if (!reception.ok) return reception
  let modele: string | undefined
  if (l.modele !== undefined) {
    if (typeof l.modele !== 'string' || !NOM_DE_MODELE.test(l.modele.trim()))
      return refus(
        `lot ${rang} : modele — nom de modèle attendu (ex. « sonnet », « haiku », « opus »).`
      )
    modele = l.modele.trim()
  }
  const titre =
    typeof l.titre === 'string'
      ? l.titre.trim().slice(0, TITRE_MAX)
      : (demande.split('\n')[0] ?? '').slice(0, 60)
  const brancheLue = lireBrancheDuLot(l, rang)
  if (!brancheLue.ok) return brancheLue
  const { branche, base } = brancheLue
  return {
    ok: true,
    lot: {
      titre,
      demande,
      fichiers: chemins.fichiers,
      critere: reception.critere,
      apres: liens.apres,
      ...(attente.motifApres ? { motifApres: attente.motifApres } : {}),
      ...(modele ? { modele } : {}),
      ...(branche && base ? { branche, base } : {})
    }
  }
}

/** Empreinte FNV-1a du contenu lu : stable, sans dépendance, utilisable côté écran. */
export function empreintePlan(plan: PlanLu): string {
  const lots = plan.lots.map((l) => {
    const base: unknown[] = [l.titre, l.demande, l.fichiers.map(normaliserChemin)]
    // Sans dépendance ni modèle, l'empreinte reste celle d'avant ces champs : un plan sur disque
    // garde sa clé (même règle pour le contexte).
    if (l.apres.length || l.modele || l.critere) base.push(l.apres)
    if (l.modele || l.critere) base.push(l.modele ?? '')
    if (l.critere) base.push(l.critere)
    if (l.branche) base.push(l.branche, l.base ?? '')
    return base
  })
  // Le parallélisme par défaut garde la clé d'avant le 2026-11-20 (défaut 3, aujourd'hui PARALLELE_MAX) :
  // sans cela, un second clic sur un plan déposé avant ce changement le relancerait.
  const parallele = plan.parallele === PARALLELE_MAX ? PARALLELE_DEFAUT_AVANT : plan.parallele
  // L'ancien plafond par défaut reste à sa place, pour la même raison : le plafond n'existe plus
  // depuis le 2026-12-19, et un plan déposé avant sans plafond choisi garde ainsi sa clé.
  const champs: unknown[] = [plan.titre, parallele, plan.lots.length * TOURS_PAR_LOT_AVANT, lots]
  if (plan.contexte) champs.push(plan.contexte)
  const texte = JSON.stringify(champs)
  let h = 0x811c9dc5
  for (let i = 0; i < texte.length; i++) {
    h ^= texte.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export function creerPlan(
  lu: PlanLu,
  opts: {
    id: string
    chef: string
    maintenant: number
    avertissements?: string[]
    dossier?: string
    copiesSeparees?: boolean
  }
): PlanDeLots {
  return {
    id: opts.id,
    chef: opts.chef,
    ...(opts.dossier ? { dossier: opts.dossier } : {}),
    ...(opts.copiesSeparees ? { copiesSeparees: true } : {}),
    cle: empreintePlan(lu),
    titre: lu.titre,
    parallele: lu.parallele,
    toursLances: 0,
    statut: 'attente-accord',
    avertissements: opts.avertissements ?? [],
    creeLe: opts.maintenant,
    ...(lu.contexte ? { contexte: lu.contexte } : {}),
    decisions: [],
    lots: lu.lots.map((l, i) => ({
      ...l,
      fichiers: [...l.fichiers],
      apres: [...l.apres],
      rang: i + 1,
      etat: 'a-faire'
    }))
  }
}

/** Ce qu'un plan peut encore recevoir comme décision : tout sauf un plan écarté. */
const PLAN_ECARTE: ReadonlySet<StatutDuPlan> = new Set(['refuse', 'remplace'])

/**
 * Une décision prise en route, notée par le chef (`de` = « chef ») ou par le fil d'un lot
 * (« lot N »). Les lots lancés ou relancés ENSUITE la reçoivent dans leur message (`promptDuLot`) ;
 * le chef la voit à son réveil. Le même texte noté deux fois n'est gardé qu'une fois.
 */
export function noterDecision(
  plan: PlanDeLots,
  texte: unknown,
  de: string,
  maintenant: number,
  remplace?: unknown
):
  | { ok: true; plan: PlanDeLots; deja?: boolean; remplacee?: string }
  | { ok: false; erreur: string } {
  if (PLAN_ECARTE.has(plan.statut))
    return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : aucune décision à y noter.` }
  if (typeof texte !== 'string' || !texte.trim())
    return { ok: false, erreur: 'decision : texte de la décision attendu.' }
  const t = texte.trim().replace(/\s+/g, ' ')
  if (t.length > DECISION_MAX)
    return {
      ok: false,
      erreur: `decision de ${t.length} caractères : ${DECISION_MAX} au plus — une décision par note.`
    }
  if (faitCreerUneCopieGit(t)) return { ok: false, erreur: `decision : ${REFUS_COPIE_EN_DOUBLE}` }
  const decisions = plan.decisions ?? []
  if (remplace !== undefined) {
    if (de !== 'chef')
      return { ok: false, erreur: 'remplace : seul le chef remplace une décision du plan.' }
    if (
      typeof remplace !== 'number' ||
      !Number.isInteger(remplace) ||
      remplace < 1 ||
      remplace > decisions.length
    )
      return {
        ok: false,
        erreur: `remplace : numéro d’une décision notée attendu (1 à ${decisions.length}).`
      }
  }
  if (decisions.some((d) => d.texte.toLowerCase() === t.toLowerCase()))
    return { ok: true, plan, deja: true }
  let ecartee = typeof remplace === 'number' ? decisions[remplace - 1] : undefined
  if (!ecartee && decisions.length >= DECISIONS_MAX) {
    ecartee = plusAncienneDecisionPerimee(plan, decisions)
    if (!ecartee) return { ok: false, erreur: refusDecisionsPleines(decisions) }
  }
  const gardees = ecartee ? decisions.filter((d) => d !== ecartee) : decisions
  return {
    ok: true,
    plan: { ...plan, decisions: [...gardees, { texte: t, de, le: maintenant }] },
    ...(ecartee ? { remplacee: ecartee.texte } : {})
  }
}

/** Les lots qu'une note nomme en tête : « Lots 3, 12 et 14 — … », « Lots 11 à 14 — … », « Tous les lots — … ». */
function destinatairesDe(plan: PlanDeLots, texte: string): LotDuPlan[] {
  if (/^\s*tous les lots(?!\p{L})/iu.test(texte)) return plan.lots
  const tete = /^\s*lots?\s+(\d+(?:\s*(?:,|\/|et|à|-)\s*\d+)*)/iu.exec(texte)?.[1]
  if (!tete) return []
  const rangs = new Set<number>()
  for (const [, debut, fin] of tete.matchAll(/(\d+)(?:\s*(?:à|-)\s*(\d+))?/gu))
    for (let rang = Number(debut); rang <= Number(fin ?? debut); rang++) rangs.add(rang)
  return plan.lots.filter((l) => rangs.has(l.rang))
}

/**
 * Au plafond de décisions sans `remplace`, libère la plus ancienne décision PÉRIMÉE : tous les lots qu'elle
 * nomme ont fini ou, si elle n'en nomme aucun, son auteur est un lot fini. Une note adressée à un lot encore
 * ouvert reste, même écrite par un lot fini : c'est pour lui qu'elle a été notée.
 */
function plusAncienneDecisionPerimee(
  plan: PlanDeLots,
  decisions: readonly DecisionDuPlan[]
): DecisionDuPlan | undefined {
  let candidate: DecisionDuPlan | undefined
  for (const d of decisions) {
    const nommes = destinatairesDe(plan, d.texte)
    const auteur = Number(/^lot\s+(\d+)$/i.exec(d.de.trim())?.[1])
    const concernes = nommes.length ? nommes : plan.lots.filter((l) => l.rang === auteur)
    if (!concernes.length || concernes.some((l) => l.etat !== 'fait')) continue
    if (!candidate || d.le < candidate.le) candidate = d
  }
  return candidate
}

/**
 * PLAN PLEIN : les décisions notées entrent dans la demande de chaque lot, d'où le plafond. Quand
 * aucune n'est périmée, le refus les numérote pour que le chef en remplace une avec `remplace`.
 */
function refusDecisionsPleines(decisions: readonly DecisionDuPlan[]): string {
  const court = (s: string): string => (s.length > 90 ? `${s.slice(0, 89)}…` : s)
  return [
    `${DECISIONS_MAX} décisions déjà notées et aucune n’est périmée (toutes visent un lot encore ouvert, ou tout le plan) : le plan n’en garde pas plus. Fais-lui place : renote-la avec « remplace » = le numéro d’une décision périmée (choix revu) :`,
    ...decisions.map((d, i) => `${i + 1}. ${court(d.texte)} (${d.de})`)
  ].join('\n')
}

/** Statuts où le chef peut ajouter des lots : le plan tourne, attend une relance, ou vient de finir. */
const AJOUT_PERMIS: ReadonlySet<StatutDuPlan> = new Set(['en-cours', 'bloque', 'termine'])

/**
 * AJOUTER DES LOTS À UN PLAN LANCÉ — le coordinateur des « Projects » de Claude range
 * chaque nouvelle demande dans un thread existant ou nouveau ; ici, une demande de l'utilisateur
 * qui prolonge le chantier rejoint le plan au lieu d'en exiger un second (refusé tant que le
 * premier tourne). Les nouveaux lots prennent les rangs suivants ; « apres » peut viser un lot déjà
 * là.
 */
export function ajouterLots(
  plan: PlanDeLots,
  brut: unknown
): { ok: true; plan: PlanDeLots; avertissements: string[] } | { ok: false; erreur: string } {
  if (!AJOUT_PERMIS.has(plan.statut))
    return {
      ok: false,
      erreur: `plan ${libelleDuStatut(plan)} : ajout impossible${plan.statut === 'suspendu-quota' || plan.statut === 'interrompu' || plan.statut === 'arrete' ? ' — l’utilisateur le reprend d’abord (bouton « Reprendre »)' : ''}.`
    }
  const ajout = lireAjout(plan, brut)
  if (!ajout.ok) return ajout
  const { bruts, lots } = ajout
  // Un ajout relance du travail : changer le titre ne doit pas racheter un lot refusé sans relance.
  const cibles = (lot: LotDuPlan | LotLu): string =>
    JSON.stringify([lot.demande, lot.fichiers.map(normaliserChemin).sort(), lot.branche, lot.base])
  const copie = plan.lots.find(
    (lot) => lot.relanceManuelle && lots.some((nouveau) => cibles(nouveau) === cibles(lot))
  )
  if (copie)
    return {
      ok: false,
      erreur: `cette demande vise les mêmes fichiers que le lot ${copie.rang} refusé sans relance. Seul l’utilisateur peut le reprendre avec « Relancer ».`
    }
  const attentes = lireAvant(plan, bruts)
  if (!attentes.ok) return attentes
  const apresExistants = plan.lots.map((l): number[] =>
    [...new Set([...prerequisDe(l), ...(attentes.parRang.get(l.rang) ?? [])])].sort((a, b) => a - b)
  )
  const cycle = refusDeCycle([...apresExistants, ...lots.map((l) => l.apres)])
  if (cycle) return { ok: false, erreur: cycle }
  const avertissements = plan.copiesSeparees ? [] : conflitsDAjout(plan, lots)
  const nouveaux: LotDuPlan[] = lots.map((l, i) => ({
    ...l,
    rang: plan.lots.length + 1 + i,
    etat: 'a-faire'
  }))
  const etendu: PlanDeLots = {
    ...plan,
    // L’avis sur un ensemble antérieur ne couvre pas les lots ajoutés, mais ses défauts restent à revérifier.
    jugementFinal: undefined,
    ...refusARappeler(plan),
    // Le travail ajouté après un accord a droit à tous ses essais de correction.
    ...(plan.jugementFinal?.etat === 'accepte' ? { correctionsDuJuge: undefined } : {}),
    statut: 'en-cours',
    raison: undefined,
    lots: [
      ...plan.lots.map((l, i) =>
        attentes.parRang.has(l.rang) ? { ...l, apres: apresExistants[i] } : l
      ),
      ...nouveaux
    ]
  }
  // Seulement ce que l'ajout change : le reste a été dit au dépôt, et un lot fini ne fait plus attendre.
  const ouverts = (p: PlanDeLots): LotDuPlan[] => p.lots.filter((l) => l.etat !== 'fait')
  const deja = new Set(alertesDeDecoupage(ouverts(plan)))
  avertissements.push(...alertesDeDecoupage(ouverts(etendu)).filter((a) => !deja.has(a)))
  return { ok: true, plan: statutApresLancements(etendu), avertissements }
}

function lireAjout(
  plan: PlanDeLots,
  brut: unknown
): { ok: true; bruts: unknown[]; lots: LotLu[] } | Refus {
  const lu = lireSource(brut, 'lots à ajouter')
  if (!lu.ok) return lu
  const { source } = lu
  const bruts = Array.isArray(source)
    ? source
    : source && typeof source === 'object' && Array.isArray((source as { lots?: unknown }).lots)
      ? ((source as { lots: unknown[] }).lots as unknown[])
      : undefined
  if (!bruts) return { ok: false, erreur: 'lots à ajouter : liste attendue ({ "lots": [ … ] }).' }
  if (bruts.length === 0) return { ok: false, erreur: 'aucun lot à ajouter.' }
  const total = plan.lots.length + bruts.length
  // PLAN PLEIN : le plafond compte les lots encore OUVERTS, pas le total. Sur le
  // plan-676a4b19, 18 lots reçus sur 20 suffisaient à refuser quatre ajouts du travail qui manquait
  // au but (tuiles de l'accueil, écrans en démonstration) : ce travail n'a jamais eu de lot. Un lot
  // reçu n'envoie plus de compte rendu, il ne pèse plus sur ce que le plafond protège.
  const ouverts = plan.lots.filter((l) => l.etat !== 'fait').length
  if (ouverts + bruts.length > LOTS_MAX)
    return {
      ok: false,
      erreur: `${ouverts} lots encore ouverts + ${bruts.length} ajouté(s) : ${LOTS_MAX} lots ouverts au plus — reçois d’abord les lots finis (« valider »), ou regroupe les lots ajoutés.`
    }
  const lus = lireLots(bruts, plan.lots.length + 1, total)
  return lus.ok ? { ok: true, bruts, lots: lus.lots } : lus
}

function conflitsDAjout(plan: PlanDeLots, lots: LotLu[]): string[] {
  const avertissements: string[] = []
  const vivants = plan.lots.filter((l) => l.etat === 'a-faire' || l.etat === 'en-cours')
  lots.forEach((l, i) => {
    const commun = vivants.find((v) => fichierCommun(v, l) !== undefined)
    if (commun)
      avertissements.push(
        `le lot ${plan.lots.length + 1 + i} annonce un fichier du lot ${commun.rang} : ils passeront l’un après l’autre.`
      )
  })
  return avertissements
}

/**
 * « AVANT » SUR UN LOT AJOUTÉ (2026-11-13, dogfood du plan-9817a640). À la réception du lot 1, le
 * chef découvre un manque qui doit passer AVANT la note finale, déjà dans le plan et pas encore
 * partie : « ajouter » ne savait que faire attendre le nouveau lot, jamais un lot existant. Le lot 6
 * aurait noté le jeu sans le travail ajouté pour lui. `avant: [6]` sur le lot ajouté fait attendre
 * le lot 6, s'il n'est pas encore parti. Rend, par rang existant, les rangs neufs qu'il attendra.
 */
function lireAvant(
  plan: PlanDeLots,
  bruts: readonly unknown[]
): { ok: true; parRang: Map<number, number[]> } | { ok: false; erreur: string } {
  const parRang = new Map<number, number[]>()
  for (let i = 0; i < bruts.length; i++) {
    const avant = (bruts[i] as Record<string, unknown>).avant
    if (avant === undefined) continue
    const rang = plan.lots.length + 1 + i
    if (!Array.isArray(avant) || avant.some((r) => !Number.isInteger(r)))
      return {
        ok: false,
        erreur: `lot ${rang} : avant — liste de numéros de lots déjà dans le plan attendue (ex. [6]).`
      }
    for (const r of avant as number[]) {
      const vise = plan.lots.find((l) => l.rang === r)
      if (!vise)
        return {
          ok: false,
          erreur: `lot ${rang} : avant — le lot ${r} n’est pas déjà dans le plan ; entre lots ajoutés ensemble, écris « apres ».`
        }
      if (vise.etat !== 'a-faire')
        return {
          ok: false,
          erreur: `lot ${rang} : avant — le lot ${r} est ${LIBELLE_ETAT[vise.etat]} : il est déjà parti, il ne peut plus attendre.`
        }
      parRang.set(r, [...(parRang.get(r) ?? []), rang])
    }
  }
  return { ok: true, parRang }
}

const STATUTS_ACTIFS: ReadonlySet<StatutDuPlan> = new Set([
  'en-cours',
  'suspendu-quota',
  'interrompu'
])

/**
 * Un dépôt de plan dans le fil `chef` : même contenu qu'un plan vivant → ce plan ; un plan qui
 * tourne → refus ; un plan en attente d'accord avec un autre contenu → remplacé (l'agent a corrigé
 * son plan avant ton clic).
 */
export function decisionDeDepot(
  plans: readonly PlanDeLots[],
  chef: string,
  cle: string
):
  | { type: 'existant'; plan: PlanDeLots }
  | { type: 'refus'; raison: string }
  | { type: 'nouveau'; remplace?: string } {
  const siens = plans.filter((p) => p.chef === chef)
  const meme = siens.find(
    (p) => p.cle === cle && (p.statut === 'attente-accord' || STATUTS_ACTIFS.has(p.statut))
  )
  if (meme) return { type: 'existant', plan: meme }
  const actif = siens.find((p) => STATUTS_ACTIFS.has(p.statut))
  if (actif) {
    const b = bilanDuPlan(actif)
    return {
      type: 'refus',
      raison: `un plan est déjà en cours (${b.faits}/${b.total} faits) — ${actif.id} : attends sa fin, ou demande à l’utilisateur de l’arrêter.`
    }
  }
  const attente = siens.find((p) => p.statut === 'attente-accord')
  return attente ? { type: 'nouveau', remplace: attente.id } : { type: 'nouveau' }
}

/**
 * Pur : les plans d'un chef qu'il ne montre pas (même règle que `planDuFil` : le dernier plan non
 * remplacé est le sien) et dont au moins un lot a un fil, le plus récent d'abord. Geste « anciens »
 * du canal os:plansDeLots : depuis que leurs lots n'ont plus de ligne dans la liste,
 * le bloc de la conv chef est le seul chemin vers ces fils.
 */
export function anciensPlansDuChef(plans: readonly PlanDeLots[], chef: string): PlanDeLots[] {
  const duChef = plans.filter((plan) => plan.chef === chef)
  const montre = duChef.filter((plan) => plan.statut !== 'remplace').at(-1)
  return duChef.filter((plan) => plan !== montre && plan.lots.some((lot) => lot.fil)).reverse()
}

/** La liste garde les fils des plans finis et les lots du plan actuel validés sans ouvrir de fil. */
export function plansPourLaListe(plans: readonly PlanDeLots[]): PlanDansLaListe[] {
  // Calculé sur TOUS les plans, même règle que `planDuFil` : un plan neuf sans fil ouvert n'est pas
  // rendu, mais c'est lui que montre le chef, et ses onglets ne disent rien des anciens lots.
  const montre = new Map<string, PlanDeLots>()
  for (const plan of plans) if (plan.statut !== 'remplace') montre.set(plan.chef, plan)
  const sortie: PlanDansLaListe[] = []
  for (const plan of plans) {
    const actuel = montre.get(plan.chef) === plan
    const lots = plan.lots.flatMap((lot) =>
      lot.fil
        ? [
            {
              rang: lot.rang,
              fil: lot.fil,
              ...(lot.etat === 'fait' ? { fait: true as const } : {})
            }
          ]
        : []
    )
    const faitsSansFil = actuel
      ? plan.lots.flatMap((lot) => (!lot.fil && lot.etat === 'fait' ? [lot.rang] : []))
      : []
    if (lots.length > 0 || faitsSansFil.length > 0)
      sortie.push({
        id: plan.id,
        chef: plan.chef,
        titre: plan.titre,
        total: plan.lots.length,
        actuel,
        lots,
        ...(faitsSansFil.length > 0 ? { faitsSansFil } : {})
      })
  }
  return sortie
}
