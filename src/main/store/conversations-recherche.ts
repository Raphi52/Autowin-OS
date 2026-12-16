import { motsDe, replier } from '../../shared/mots'
import { creerVoisinage, type IndexVoisinage } from './voisinage'
import { creerIndexInverse, type IndexInverse } from './index-inverse'
import type { Conversation, Msg } from './conversations'
import { cleDesMots, texteAIndexer } from './conversations-persistance'
import {
  classer,
  evaluerMessage,
  motsCherchables,
  racine,
  type Candidat,
  type ConversationExtrait,
  type ConversationRecherche,
  type MotsDeRecherche
} from './conversations-classement'

/**
 * Options des recherches : classée (`search`), littérale et par contenu. Chaque recherche ne lit que les
 * champs qui la concernent.
 */
export interface OptionsRecherche {
  limite?: number
  extraitsParConversation?: number
  /**
   * Temps maximum accorde au parcours. Absent = pas de limite.
   *
   * Le cout croit avec le corpus : ~35 ms sur 1197 conversations aujourd'hui, le triple sur un
   * corpus triple. Une garantie qui depend d'une taille de donnees est un sursis, pas une
   * garantie. Sous budget, la recherche rend ce qu'elle a TROUVE au lieu de finir a tout prix.
   *
   * Compromis assume et nomme : le resultat peut etre INCOMPLET. Pour un rappel -- un confort,
   * jamais une autorite -- un resultat partiel rendu a temps vaut mieux qu'une interface qui se
   * figeait. C'est pourquoi ce budget est un PARAMETRE et non une valeur en dur : il serait
   * inacceptable pour `conversation_search`, que l'agent appelle en attendant une reponse
   * complete.
   */
  budgetMs?: number
}

/** Les deux index de la recherche classée, une fois construits. */
interface IndexRecherche {
  voisinage: IndexVoisinage
  inverse: IndexInverse
}

/** Une conversation qui porte le terme, avec le nombre de ses occurrences (recherche par contenu). */
export interface TrouveeParContenu {
  id: string
  extrait: string
  occurrences: number
}

function limites(options?: OptionsRecherche): { limite: number; parConversation: number } {
  const limite = Math.max(1, Math.min(50, Math.floor(options?.limite ?? 10) || 10))
  const parConversation = Math.max(
    1,
    Math.min(20, Math.floor(options?.extraitsParConversation ?? 3) || 3)
  )
  return { limite, parConversation }
}

/**
 * LA RECHERCHE SE FAIT PAR TRANCHES, JAMAIS D'UN TRAIT.
 *
 * Un travail de recherche ou de construction des index rend la main au fil principal tous les
 * `MESSAGES_PAR_TRANCHE` messages, ou plus tôt après `TRANCHE_MAX_MS` de calcul continu. Mesuré sur le corpus
 * réel (1616 fils, 15 691 messages) : d'un trait, la première recherche classée bloquait le fil principal
 * 3,5 s, et chaque recherche par frappe 300 ms.
 */
const MESSAGES_PAR_TRANCHE = 48
const TRANCHE_MAX_MS = 8

/** Décide quand rendre la main : une tranche pleine de messages, ou quelques millisecondes de calcul. */
class Cadence {
  private compte = 0
  private debut = performance.now()

  /** Vrai quand il faut céder la main avant de poursuivre. */
  arret(): boolean {
    this.compte += 1
    if (this.compte < MESSAGES_PAR_TRANCHE && performance.now() - this.debut < TRANCHE_MAX_MS) {
      return false
    }
    this.compte = 0
    this.debut = performance.now()
    return true
  }
}

/**
 * Mène un travail par tranches SANS rendre la main : pour les appelants qui ne peuvent pas attendre (le rappel
 * du tour, les tests). Même résultat que `menerParTranches` ; `surTranche` compte les pauses.
 */
function menerAuBout<T>(travail: Generator<void, T, void>, surTranche?: () => void): T {
  for (let etape = travail.next(); ; etape = travail.next()) {
    if (etape.done) return etape.value
    surTranche?.()
  }
}

/**
 * Mène un travail par tranches en rendant la main au fil principal entre deux tranches : aucun appel ne garde
 * le fil principal plus longtemps qu'une tranche.
 */
async function menerParTranches<T>(
  travail: Generator<void, T, void>,
  surTranche?: () => void
): Promise<T> {
  for (let etape = travail.next(); ; etape = travail.next()) {
    if (etape.done) return etape.value
    surTranche?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/**
 * LE TERME CHERCHÉ DANS LE TEXTE BRUT, sans copie repliée.
 *
 * Chaque caractère du terme replié devient la classe des caractères BRUTS qui se replient sur lui (accents,
 * casse), suivie des marques combinantes qu'un repliage supprime. Une recherche ainsi formée trouve les mêmes
 * messages et les mêmes occurrences que chercher le terme replié dans le texte replié, sans garder une seconde
 * copie du corpus en mémoire : le cache du texte replié coûtait +90 Mo mesurés sur le corpus réel.
 *
 * Mesure sur le corpus réel (dix termes, dont accents et capitales) : mêmes messages, mêmes occurrences ;
 * 30 à 80 ms par passe, contre 270 à 340 ms pour le repliage à chaque appel.
 */
const classesDeCaracteres = new Map<string, string>()

/** Au-delà de ce point de code, aucun caractère brut ne se replie sur une lettre de base. */
const PLAFOND_REPLIAGE = 0x1eff

function motifDuTerme(terme: string): RegExp | undefined {
  const aiguille = replier(terme).trim()
  if (!aiguille) return undefined
  return new RegExp([...aiguille].map(classeDuCaractere).join(''), 'gu')
}

/** La classe d'un caractère replié : ses formes brutes, puis les marques combinantes. Calculée une fois. */
function classeDuCaractere(caractere: string): string {
  const connue = classesDeCaracteres.get(caractere)
  if (connue !== undefined) return connue
  const formes = new Set<string>([caractere])
  for (let code = 0; code <= PLAFOND_REPLIAGE; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue
    const brut = String.fromCharCode(code)
    if (replier(brut) === caractere) formes.add(brut)
  }
  const classe = `(?:[${[...formes].map(echapperDansClasse).join('')}])[\\u0300-\\u036f]*`
  classesDeCaracteres.set(caractere, classe)
  return classe
}

/** Les caractères qui ont un sens dans une classe d'expression régulière : ils se précèdent d'une barre oblique. */
const CARACTERES_A_ECHAPPER = new Set(['\\', ']', '[', '^', '-'])

function echapperDansClasse(caractere: string): string {
  return CARACTERES_A_ECHAPPER.has(caractere) ? `\\${caractere}` : caractere
}

/**
 * Les mots qui annoncent que ce qui precede n'est PLUS vrai.
 *
 * Un extrait coupe juste avant l'un d'eux fait passer un choix abandonne pour le choix actuel. Ce
 * n'est pas une imprecision, c'est un contresens : le lecteur agit sur une consigne revoquee.
 */
const REVIREMENTS =
  /\b(mais|cependant|toutefois|neanmoins|finalement|en fait|plutot|abandonn\w*|remplac\w*|annul\w*|revenu|desormais|depuis)\b/i

/**
 * La FENETRE autour du terme trouve, prise sur le texte d'ORIGINE (accents et casse intacts).
 *
 * Rendre le message entier noierait le terme dans des milliers de caracteres ; n'en rendre que le
 * terme ne dirait pas dans quelle phrase il se trouve. Les bords coupes sont marques : une
 * troncature muette se lit comme un texte complet.
 *
 * ET SURTOUT : si la suite du message REVIENT sur ce qui vient d'etre dit, la fenetre s'etend pour
 * l'inclure. Sans cela « on utilisait l'ambre [...] mais on a ABANDONNE cette convention » se
 * lisait comme une affirmation encore valide -- le mode d'echec meme que ce rappel doit eviter, et
 * qu'un simple « ... » ne signalait pas (il ne distingue pas « coupe sans consequence » de « coupe
 * au point d'inverser le sens »).
 */
function fenetre(origine: string, position: number, longueur: number): string {
  const MARGE = 120
  /** Jusqu'ou chercher un revirement au-dela de la marge : une phrase ou deux, pas le message. */
  const PORTEE_REVIREMENT = 400
  const debut = Math.max(0, position - MARGE)
  let fin = Math.min(origine.length, position + longueur + MARGE)

  // La suite immediate revient-elle sur ce qui precede ? Si oui, on l'inclut jusqu'a la fin de sa
  // phrase -- mieux vaut un extrait plus long qu'un extrait qui dit le contraire du message.
  const suite = origine.slice(fin, Math.min(origine.length, fin + PORTEE_REVIREMENT))
  // Cherche sur la forme REPLIEE : la liste est en ASCII, la suite garde ses accents. « plutôt » et
  // « néanmoins » -- les formes normales en francais -- ne matchaient pas, donc le correctif etait
  // MUET sur les connecteurs les plus courants. Les positions se correspondent : `replier` ne change
  // ni la longueur ni l'ordre des caracteres (NFD puis suppression des seuls diacritiques isoles).
  const contraste = replier(suite).match(REVIREMENTS)
  if (contraste?.index !== undefined) {
    const finDePhrase = suite.indexOf('.', contraste.index)
    const jusqua = finDePhrase >= 0 ? finDePhrase + 1 : suite.length
    fin = Math.min(origine.length, fin + jusqua)
  }

  const coeur = origine.slice(debut, fin).replace(/\s+/g, ' ').trim()
  /*
   * QUAND L'EXTRAIT S'ARRETE AVANT LA FIN, IL LE DIT — en mots, pas par trois points.
   *
   * Un « ... » ne distingue pas « coupe sans consequence » de « coupe au point d'inverser le sens ».
   * Or aucune liste de connecteurs ne captera tous les revirements : « le violet a pris sa place »
   * n'en contient aucun. Plutot que d'empiler des motifs en esperant couvrir la langue, l'extrait
   * AVOUE qu'il est partiel. Une incertitude declaree se verifie ; une affirmation tronquee, non.
   */
  const debutCoupe = debut > 0 ? '...' : ''
  const finCoupee =
    fin < origine.length
      ? ` […suite du message non montree — ouvre la conversation avant de t'y fier]`
      : ''
  return debutCoupe + coeur + finCoupee
}

/** Le budget commence après l'indexation. Vérifier aussi au milieu d'un fil très long. */
class Budget {
  private readonly echeance: number | undefined
  private messages = 0

  constructor(budget?: number) {
    this.echeance = budget === undefined ? undefined : budget <= 0 ? 0 : Date.now() + budget
  }

  epuise(): boolean {
    return this.echeance !== undefined && (this.messages & 255) === 0 && Date.now() > this.echeance
  }

  compterMessage(): boolean {
    this.messages += 1
    return this.epuise()
  }
}

function resultat(
  conversation: Conversation,
  extraits: ConversationExtrait[],
  score: number
): ConversationRecherche {
  return {
    id: conversation.id,
    title: conversation.title,
    provider: conversation.provider,
    ...(conversation.projectPath ? { projectPath: conversation.projectPath } : {}),
    updatedAt: conversation.updatedAt,
    messageCount: conversation.messages.length,
    extraits,
    score
  }
}

/** La réponse qui suit une question peut être pertinente même sans les mots demandés.
 * Les rangs sont croissants. Seule la réponse déjà annexée peut donc être citée deux fois. */
function retenirExtrait(
  messages: readonly Msg[],
  rang: number,
  contenu: string,
  position: number,
  extraits: ConversationExtrait[],
  limite: number
): number {
  const { role, ts } = messages[rang]
  extraits.push({ role, ts, extrait: fenetre(contenu, position, 0) })
  const suivant = messages[rang + 1]
  if (role !== 'user' || suivant?.role !== 'assistant' || extraits.length >= limite) return rang
  const reponse = suivant.content
  if (typeof reponse !== 'string' || !reponse.trim()) return rang
  extraits.push({ role: suivant.role, ts: suivant.ts, extrait: fenetre(reponse, 0, 0) })
  return rang + 1
}

/** Un revirement peut ne reprendre aucun mot de la demande. Il reste visible au-delà de la limite. */
function* ajouterRevirement(
  messages: readonly Msg[],
  dernierRang: number,
  extraits: ConversationExtrait[],
  cadence: Cadence
): Generator<void, void, void> {
  for (const suivant of messages.slice(dernierRang + 1)) {
    const contenu = suivant.content
    if (typeof contenu !== 'string') continue
    if (cadence.arret()) yield
    if (!REVIREMENTS.test(replier(contenu))) continue
    extraits.push({
      role: suivant.role,
      ts: suivant.ts,
      extrait: `[la suite revient sur ce qui precede] ${fenetre(contenu, 0, 0)}`
    })
    break
  }
}

interface Parcours {
  mots: MotsDeRecherche
  voisinage: IndexVoisinage
  parConversation: number
  cadence: Cadence
  budget: Budget
}

interface Corpus {
  filsSansTri(): Conversation[]
  listAvecTexte(): Conversation[]
  compterTranche(): void
}

export class RechercheConversations {
  constructor(private readonly corpus: Corpus) {}

  // Une chaîne par message évite qu'un tableau de sous-chaînes retienne tout le texte replié.
  private readonly motsParMessage = new Map<string, string>()
  private index?: IndexRecherche
  /** Incrémenté à chaque remise à zéro : une construction interrompue n'écrit jamais dans un index neuf. */
  private generationIndex = 0
  /** La construction en cours, reprise tranche par tranche ; absente quand il n'y en a pas. */
  private constructionIndex?: Generator<void, void, void>
  /** Messages arrivés PENDANT la construction : rejoués à la fin, pour qu'aucun ne manque. */
  private fileIndex?: Array<{ id: string; contenu: string }>
  /** Le préchauffage en arrière-plan en cours : un seul à la fois. */
  private prechauffage?: Promise<void>

  /** Vrai quand les index de la recherche classée existent : la recherche ne construit alors plus rien. */
  indexPret(): boolean {
    return this.index !== undefined
  }

  /**
   * Construit les index en arrière-plan, par tranches : le fil principal reste libre entre deux tranches.
   * Le premier calcul part au tour suivant : l'appel lui-même ne fait aucun travail, il rend tout de suite.
   * Idempotent : un préchauffage déjà en cours est attendu, et un index prêt ne coûte rien.
   */
  prechaufferIndex(): Promise<void> {
    if (this.index) return Promise.resolve()
    this.prechauffage ??= new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => menerParTranches(this.achevementIndex(), this.corpus.compterTranche))
      .then(
        () => undefined,
        // Le rappel est un confort : un échec de la construction ne fait pas échouer le tour qui l'attend. La
        // recherche classée restera indisponible, et l'erreur reste visible dans le journal.
        (erreur: unknown) => {
          console.warn('[conversations] préparation de l’index de recherche en échec', erreur)
        }
      )
      .finally(() => {
        this.prechauffage = undefined
      })
    return this.prechauffage
  }

  oublierFil(): void {
    this.invaliderIndex()
    this.motsParMessage.clear()
  }

  /**
   * Remet les index à zéro : un changement qui n'est pas un simple ajout de message (suppression, relecture
   * complète) les rendrait périmés. La prochaine recherche classée, ou le préchauffage, les reconstruit.
   */
  invaliderIndex(): void {
    this.index = undefined
    this.constructionIndex = undefined
    this.fileIndex = undefined
    this.generationIndex += 1
  }

  /**
   * Achève la construction des index, tranche par tranche, puis les rend. Une recherche classée passe par
   * là : menée en asynchrone, elle cède la main pendant la construction.
   */
  private *achevementIndex(): Generator<void, IndexRecherche, void> {
    for (;;) {
      if (this.index) return this.index
      this.constructionIndex ??= this.construireIndexTranches()
      let etape: IteratorResult<void, void>
      try {
        etape = this.constructionIndex.next()
      } catch (erreur) {
        // Une construction qui échoue ne laisse aucun état à moitié écrit : la file et la construction repartent à zéro.
        this.invaliderIndex()
        throw erreur
      }
      if (etape.done) this.constructionIndex = undefined
      else yield
    }
  }

  /**
   * Construction des deux index à partir d'une PHOTO du corpus (fils actifs et archivés légers), par tranches
   * de messages. Les messages qui arrivent pendant la construction sont mis de côté, puis rejoués à la fin.
   */
  private *construireIndexTranches(): Generator<void, void, void> {
    const generation = this.generationIndex
    // Un message ARCHIVÉ entre dans la photo par lui-même : son texte, figé, se relit de la base au moment
    // de l'indexer, au lieu de tout le texte des archives lu d'un coup.
    const photo = this.corpus.filsSansTri().map((fil) => ({
      id: fil.id,
      contenus: fil.messages.flatMap(texteAIndexer)
    }))
    this.fileIndex = []
    // Les mots ENTIERS au decoupage, la racine fournie a part : l'index compte alors la presence des deux, ce
    // dont la ponderation par le mot rencontre a besoin pour discriminer.
    // `cle` : celle du message en cours (`cleDesMots`), lue par le découpage que le voisinage rappelle.
    let cle: string | undefined
    const voisinage = creerVoisinage((texte) => this.motsDuMessage(texte, cle), racine)
    const inverse = creerIndexInverse()
    const cadence = new Cadence()
    for (const { id, contenus } of photo) {
      for (const element of contenus) {
        const contenu = typeof element === 'string' ? element : element.content
        if (typeof contenu !== 'string') continue
        cle = typeof element === 'string' ? contenu : cleDesMots(element, contenu)
        voisinage.ajouter(contenu)
        inverse.ajouter(id, this.motsDuMessage(contenu, cle).map(racine))
        cle = undefined
        if (cadence.arret()) {
          if (generation !== this.generationIndex) return
          yield
        }
      }
    }
    if (generation !== this.generationIndex) return
    for (const { id, contenu } of this.fileIndex ?? []) {
      voisinage.ajouter(contenu)
      inverse.ajouter(id, this.motsDuMessage(contenu).map(racine))
    }
    this.fileIndex = undefined
    this.index = { voisinage, inverse }
  }

  /**
   * Enregistre un message dans les index, sans rien reconstruire. Sans effet tant que rien n'est construit ;
   * pendant une construction, le message attend sa fin.
   */
  indexerMessage(conversationId: string, contenu: unknown): void {
    if (typeof contenu !== 'string') return
    if (this.fileIndex) {
      this.fileIndex.push({ id: conversationId, contenu })
      return
    }
    if (!this.index) return
    // Le voisinage ABSORBE le message au lieu d'etre jete : c'etait le poste dominant du gel
    // (~90 ms par tour a reconstruire tout le corpus, contre O(mots du message) ici).
    this.index.voisinage.ajouter(contenu)
    this.index.inverse.ajouter(conversationId, this.motsDuMessage(contenu).map(racine))
  }

  /** Les mots d'un message, joints par une espace (la forme gardée en cache, lue par `motCorrespondant`). */
  private motsMemoises(contenu: string, cle = contenu): string {
    const connu = this.motsParMessage.get(cle)
    if (connu !== undefined) return connu
    const mots = motsDe(contenu).join(' ')
    // Borne de securite : un corpus qui grossit ne doit pas faire grossir ce cache sans fin.
    if (this.motsParMessage.size > 40_000) this.motsParMessage.clear()
    this.motsParMessage.set(cle, mots)
    return mots
  }

  /** Les mots d'un message en tableau, pour les index : un tableau éphémère, rien n'en est gardé. */
  private motsDuMessage(contenu: string, cle = contenu): string[] {
    const joints = this.motsMemoises(contenu, cle)
    return joints === '' ? [] : joints.split(' ')
  }

  /** Un terme trop court pour l'index, comme « 5A », reste cherchable tel quel. */
  private *chercherLitterale(
    terme: string,
    options?: OptionsRecherche
  ): Generator<void, ConversationRecherche[], void> {
    const motif = motifDuTerme(terme)
    if (!motif) return []
    const { limite, parConversation } = limites(options)
    const trouvees: ConversationRecherche[] = []
    const cadence = new Cadence()
    for (const conversation of this.corpus.listAvecTexte()) {
      const extraits: ConversationExtrait[] = []
      for (const message of conversation.messages) {
        // Une seule lecture : un message archivé relit son texte dans la base à chaque accès.
        const contenu = message.content
        if (typeof contenu !== 'string') continue
        if (cadence.arret()) yield
        motif.lastIndex = 0
        const occurrence = motif.exec(contenu)
        if (!occurrence) continue
        extraits.push({
          role: message.role,
          ts: message.ts,
          extrait: fenetre(contenu, occurrence.index, occurrence[0].length)
        })
        if (extraits.length >= parConversation) break
      }
      if (extraits.length === 0) continue
      // Une correspondance littérale est certaine, même sans mot indexé.
      trouvees.push(resultat(conversation, extraits, 1))
      if (trouvees.length >= limite) break
    }
    return trouvees
  }

  /** La barre latérale filtre les fils sans élargir le terme aux synonymes. */
  rechercherParContenu(terme: string, options?: OptionsRecherche): TrouveeParContenu[] {
    return menerAuBout(this.chercherParContenu(terme, options), this.corpus.compterTranche)
  }

  /** Même résultat que `rechercherParContenu`, mené par tranches : c'est la frappe de la barre laterale. */
  rechercherParContenuAsync(
    terme: string,
    options?: OptionsRecherche
  ): Promise<TrouveeParContenu[]> {
    return menerParTranches(this.chercherParContenu(terme, options), this.corpus.compterTranche)
  }

  private *chercherParContenu(
    terme: string,
    options?: OptionsRecherche
  ): Generator<void, TrouveeParContenu[], void> {
    const motif = motifDuTerme(terme)
    if (!motif) return []
    // Plafond LARGE : ce resultat sert a surligner une liste, pas a rendre un top-N. Le borner a 50
    // (comme `search`) ferait disparaitre des conversations qui contiennent pourtant le mot.
    const limite = Math.max(1, Math.min(5_000, Math.floor(options?.limite ?? 2_000) || 2_000))
    const trouvees: TrouveeParContenu[] = []
    const cadence = new Cadence()
    for (const conversation of this.corpus.listAvecTexte()) {
      let extrait: string | undefined
      let occurrences = 0
      for (const message of conversation.messages) {
        // Une seule lecture : un message archivé relit son texte dans la base à chaque accès.
        const contenu = message.content
        if (typeof contenu !== 'string') continue
        if (cadence.arret()) yield
        motif.lastIndex = 0
        for (let occurrence = motif.exec(contenu); occurrence; occurrence = motif.exec(contenu)) {
          if (extrait === undefined) {
            extrait = fenetre(contenu, occurrence.index, occurrence[0].length)
          }
          occurrences += 1
        }
      }
      if (extrait === undefined) continue
      trouvees.push({ id: conversation.id, extrait, occurrences })
      if (trouvees.length >= limite) break
    }
    return trouvees
  }

  search(terme: string, options?: OptionsRecherche): ConversationRecherche[] {
    return menerAuBout(this.chercherClassee(terme, options), this.corpus.compterTranche)
  }

  /**
   * Même résultat que `search`, mené par tranches : le fil principal reste libre pendant la recherche et pendant
   * la construction des index. C'est la version des appelants qui tournent sur le fil principal (outil).
   */
  searchAsync(terme: string, options?: OptionsRecherche): Promise<ConversationRecherche[]> {
    return menerParTranches(this.chercherClassee(terme, options), this.corpus.compterTranche)
  }

  private *chercherClassee(
    terme: string,
    options?: OptionsRecherche
  ): Generator<void, ConversationRecherche[], void> {
    const entiers = motsDe(terme)
    if (!entiers.length) return yield* this.chercherLitterale(terme, options)

    const { voisinage, inverse } = yield* this.achevementIndex()
    const mots = motsCherchables(entiers, voisinage)
    const { limite, parConversation } = limites(options)
    const candidates = inverse.candidates([...mots.demandes, ...mots.elargis])
    const budget = new Budget(options?.budgetMs)
    const cadence = new Cadence()
    const parcours = { mots, voisinage, parConversation, cadence, budget }
    const trouvees: Candidat[] = []
    for (const fil of this.corpus.listAvecTexte()) {
      if (candidates && !candidates.has(fil.id)) continue
      if (budget.epuise()) break
      const candidat = yield* this.examinerFil(fil, parcours)
      if (candidat) trouvees.push(candidat)
    }
    return yield* classer(
      trouvees,
      entiers,
      mots.demandes,
      voisinage,
      this.corpus.filsSansTri(),
      cadence,
      limite
    )
  }

  private *examinerFil(
    fil: Conversation,
    { mots, voisinage, parConversation, cadence, budget }: Parcours
  ): Generator<void, Candidat | undefined, void> {
    const extraits: ConversationExtrait[] = []
    const masques: number[] = []
    let dernierRang = -1
    let meilleurScore = 0
    for (const [rang, message] of fil.messages.entries()) {
      // Un accès à content peut relire le texte d'une archive.
      const contenu = message.content
      if (typeof contenu !== 'string') continue
      if (budget.compterMessage()) break
      if (cadence.arret()) yield
      const joints = this.motsMemoises(contenu, cleDesMots(message, contenu))
      const evaluation = evaluerMessage(contenu, joints, mots, voisinage)
      if (!evaluation) continue
      if (evaluation.masque) masques.push(evaluation.masque)
      // Additionner les scores favoriserait les fils longs qui dispersent les mots de la demande.
      if (evaluation.score > meilleurScore) meilleurScore = evaluation.score
      if (extraits.length < parConversation && rang > dernierRang) {
        dernierRang = retenirExtrait(
          fil.messages,
          rang,
          contenu,
          evaluation.position,
          extraits,
          parConversation
        )
      }
    }
    if (meilleurScore === 0) return undefined
    yield* ajouterRevirement(fil.messages, dernierRang, extraits, cadence)
    return { resultat: resultat(fil, extraits, meilleurScore), masques }
  }
}
