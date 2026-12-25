/**
 * Ce qui fait qu'un candidat de veille est ACCEPTABLE, et ce qui le fait refuser.
 *
 * La veille lit des notes de version de produits concurrents et en tire des candidats de chantier. Le
 * risque n'est pas de rater une nouveauté : c'est d'en INVENTER une. Un modèle à qui on demande « qu'a
 * sorti Kimi ce mois-ci » produit une réponse plausible même sans avoir rien lu, et une liste de features
 * imaginaires est bien pire qu'une liste vide — elle envoie construire ce qui n'existe pas.
 *
 * D'où la règle unique de ce module : un candidat porte l'URL, la date et la LIGNE CITÉE d'où il vient,
 * sinon il n'entre pas. La citation n'est pas décorative, c'est la pièce qu'un vérificateur hors modèle
 * rejoue : on récupère l'URL et on cherche la citation dedans. Absente → candidat refusé.
 *
 * Aucun refus n'est silencieux. Chaque candidat écarté sort avec sa raison, parce qu'une veille qui filtre
 * sans le dire se lit comme une veille qui n'a rien trouvé.
 */

/** Ce que la vue Tickets affiche, une ligne par candidat. */
export interface CandidatVeille {
  /** Clé stable, calculée : deux passes sur la même entrée ne créent pas deux candidats. */
  id: string
  /** Le produit concurrent — « Codex », « OpenCode »… tel qu'écrit dans la liste de sources. */
  concurrent: string
  titre: string
  /** L'URL RÉELLEMENT lue, pas la page d'accueil du produit. */
  url: string
  /** La date portée par l'entrée lue. Pas la date de la passe : ce qui compte est l'âge de la nouveauté. */
  dateSource: string
  /** La ligne recopiée de la page. C'est elle qu'un vérificateur rejoue. */
  citation: string
  /** Langue dans laquelle la source a été lue : plusieurs concurrents ne publient qu'en anglais. */
  langue?: string
  /**
   * Ce que l'entrée EST : un ajout de capacité, ou une correction.
   *
   * Constaté sur la première passe réelle : sur 10 candidats tirés d'un CHANGELOG, 8 étaient des
   * corrections de bugs — « corrige la connexion OAuth MCP », « pings keepalive contre un timeout »,
   * « corrige un crash sur les chemins UNC ». Proposer d'implémenter la correction d'un bug qu'on n'a
   * pas n'a aucun sens, et les deux vraies features étaient noyées dans le lot.
   */
  type: TypeEntree
  /** Contrat étendu (14/08) : quoi / pourquoi / comment, affichés dépliés dans l'onglet Tickets. */
  what?: string
  why?: string
  how?: string
  /**
   * PERTINENCE pour Autowin, 0-100, telle que le scout l'a jugée : à quel point cette nouveauté
   * mérite d'être reprise ici. `undefined` = le scout n'en a pas donné (source ancienne, ou modèle
   * qui a ignoré la consigne) — on ne l'invente pas, l'absence est un fait distinct d'un zéro.
   */
  pertinence?: number
  /** Le prompt prêt à partir dans le chat. */
  prompt: string
  /** Quand la passe a vu cette entrée pour la première fois. */
  vuLe: string
  /**
   * `perime` n'est JAMAIS écrit sur disque ni posé par un humain : il est CALCULÉ au moment de servir
   * le stock (`servirCandidats`), quand la ligne citée d'une correction n'est plus dans son fichier,
   * ou quand la piste est restée plus de 30 jours sans choix.
   */
  statut: StatutMarquable | 'perime'
  /**
   * Pourquoi ce candidat ne peut plus être pris : `ligne` = sa ligne citée n'est plus dans le fichier,
   * `age` = vu il y a plus de 30 jours sans choix. CALCULÉ au service (`servirCandidats`), jamais écrit.
   */
  blocage?: 'ligne' | 'age'
}

/** Les statuts qu'un humain pose depuis la vue (et que `veille:marquer` accepte). */
export type StatutMarquable = 'nouveau' | 'ecarte' | 'prompte'

/**
 * La nature d'une entrée de notes de version.
 *
 * Les trois natures sont CONSERVÉES, et c'est un revirement assumé : la première version refusait tout
 * ce qui n'était pas un `ajout`, ce qui écartait 19 entrées sur 21 dans un seul CHANGELOG. Écarter
 * n'était pas idiot — on ne réimplémente pas le correctif d'un bug qu'on n'a pas — mais ça jetait de
 * l'information que l'utilisateur veut voir : ce que les concurrents CORRIGENT dit aussi où ils butent.
 *
 * La séparation se fait donc à l'AFFICHAGE (deux colonnes), pas à l'entrée. Ce qui reste refusé, c'est
 * seulement ce qui n'a pas de preuve : citation, date ou URL manquantes.
 */
export type TypeEntree = 'ajout' | 'correction' | 'autre'

/** Ramène ce qu'un scout a écrit à l'une des trois natures. Inconnu → `autre`, jamais deviné. */
function natureDe(brut: string | undefined): TypeEntree {
  const valeur = brut?.trim().toLowerCase()
  return valeur === 'ajout' || valeur === 'correction' ? valeur : 'autre'
}

/** Ce qu'un scout rend : les champs bruts, avant tout contrôle. */
export interface CandidatBrut {
  concurrent?: string
  titre?: string
  url?: string
  dateSource?: string
  citation?: string
  langue?: string
  type?: string
  /** Pertinence 0-100 telle que rendue par le scout ; bornée à l'entrée, jamais crue sur parole. */
  pertinence?: number
  /** Contrat étendu du scout interne (14/08) : ce que ça fait / pourquoi l'usage le réclame / le 1er pas. */
  what?: string
  why?: string
  how?: string
}

/**
 * Ramène une pertinence brute (nombre, chaîne numérique, hors bornes) à un entier 0-100, ou
 * `undefined`. Piège trouvé par test : `Number(null)`, `Number('')` et `Number([])` valent `0`, pas
 * `NaN` — accepter aveuglément `Number(valeur)` aurait transformé une note ABSENTE en un vrai zéro,
 * exactement le mensonge que le champ optionnel doit éviter. On n'accepte donc QUE `number` ou une
 * chaîne non vide entièrement numérique.
 */
export function bornerPertinence(valeur: unknown): number | undefined {
  let n: number
  if (typeof valeur === 'number') n = valeur
  else if (typeof valeur === 'string' && valeur.trim() !== '') n = Number(valeur)
  else return undefined
  if (!Number.isFinite(n)) return undefined
  return Math.max(0, Math.min(100, Math.round(n)))
}

export type RaisonRefus =
  | 'concurrent manquant'
  | 'titre manquant'
  | 'url manquante'
  | 'url non http(s)'
  | 'date manquante'
  | 'citation manquante'
  | 'citation trop courte'
  | 'nature non precisee'
  | 'deja connu'

export interface Refus {
  raison: RaisonRefus
  brut: CandidatBrut
}

/**
 * Longueur minimale d'une citation.
 *
 * Une citation de trois mots ne prouve rien : « nouvelle fonctionnalité » se retrouve dans n'importe
 * quelle page, donc le vérificateur passerait au vert sur un candidat inventé. Quarante caractères, c'est
 * assez pour qu'une phrase recopiée soit unique dans sa page, et assez peu pour ne pas exiger un
 * paragraphe entier.
 */
export const CITATION_MINIMUM = 40

/**
 * Minimum pour une citation INTERNE : une ligne de code, pas une phrase.
 *
 * Dix caracteres suffisent a exclure un fragment inutilisable (`}`, `return`) sans refuser une ligne
 * courte et parfaitement probante.
 */
const CITATION_MINIMUM_INTERNE = 10

/**
 * Titre réduit à sa forme comparable, pour reconnaître la même entrée d'une passe à l'autre.
 *
 * Les notes de version se réécrivent : une majuscule change, un point final apparaît, deux espaces se
 * glissent. Comparer les titres bruts créerait un doublon à chaque retouche cosmétique.
 */
export function normaliserTitre(titre: string): string {
  return titre
    .toLocaleLowerCase('fr')
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/[.,;:!?()[\]«»"'’]/g, '')
    .trim()
}

/**
 * La clé de déduplication : le produit, l'URL, et le titre normalisé.
 *
 * L'URL seule ne suffit pas — une page de notes de version porte toutes les versions, donc chaque entrée
 * partage l'URL de ses voisines. Le titre seul ne suffit pas non plus : deux concurrents peuvent sortir
 * « support MCP » la même semaine, et ce sont bien deux candidats.
 */
export function cleDedup(candidat: Pick<CandidatBrut, 'concurrent' | 'url' | 'titre'>): string {
  return [
    (candidat.concurrent ?? '').trim().toLocaleLowerCase('fr'),
    ancrageSansLigne((candidat.url ?? '').trim()),
    normaliserTitre(candidat.titre ?? '')
  ].join('|')
}

/**
 * L'ancrage INTERNE perd son numero de ligne ; une URL web n'est PAS touchee.
 *
 * fix-ok: la cle portait `src/main/truc.ts:123`. Le meme defaut re-ancre une ligne plus loin
 * produisait donc une cle neuve et revenait « nouveau » — d'ou 28 candidats tous 'ecarte' qui ne
 * restaient pas ecartes. Deux candidats sur le meme FICHIER sont le meme sujet. Pour une URL web,
 * en revanche, l'URL reste entiere dans la cle EXPRES : une page de notes de version porte toutes
 * les versions, la retirer fondrait des candidats concurrents legitimement distincts.
 */
function ancrageSansLigne(url: string): string {
  return ancrageInterne(url) ? url.replace(/:\d+$/, '') : url
}

/**
 * La SECONDE cle : le concurrent et le titre seuls, sans aucune adresse.
 *
 * Elle rattrape le defaut re-formule ET re-ancre ailleurs — ce que la premiere cle laisse passer.
 * Le concurrent y reste, sinon deux produits qui sortent « support MCP » la meme semaine fusionnent.
 */
export function cleTitre(candidat: Pick<CandidatBrut, 'concurrent' | 'titre'>): string {
  return `titre::${(candidat.concurrent ?? '').trim().toLocaleLowerCase('fr')}|${normaliserTitre(candidat.titre ?? '')}`
}

/** Les cles d'un candidat : toucher l'UNE OU L'AUTRE suffit a le tenir pour deja connu. */
export function clesCandidat(
  candidat: Pick<CandidatBrut, 'concurrent' | 'url' | 'titre'>
): string[] {
  return [cleDedup(candidat), cleTitre(candidat)]
}

function urlAcceptable(url: string): boolean {
  try {
    const analysee = new URL(url)
    // `http`/`https` seulement : un `file:` ou un `data:` ne serait pas une source publique vérifiable.
    return analysee.protocol === 'http:' || analysee.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Ancrage INTERNE : `chemin/du/fichier.ts:123`.
 *
 * Un candidat tire du depot n'a pas d'URL publique — son adresse verifiable est le fichier et la
 * ligne. Le champ `url` du modele signifie « ou aller voir » : l'ancrage y tient exactement le meme
 * role, et l'exigence de fond (une adresse qu'un verificateur peut rouvrir) est respectee. La forme
 * est CONTRAINTE (chemin sous `src/` ou `scripts/`, suivi d'un numero de ligne) pour qu'une chaine
 * quelconque ne passe pas pour un ancrage.
 */
export function ancrageInterne(valeur: string): boolean {
  return /^(?:src|scripts)\/[\w./-]+:\d+$/.test(valeur)
}

function premierRefus(brut: CandidatBrut): RaisonRefus | undefined {
  if (!brut.concurrent?.trim()) return 'concurrent manquant'
  if (!brut.titre?.trim()) return 'titre manquant'
  if (!brut.url?.trim()) return 'url manquante'
  if (!urlAcceptable(brut.url.trim()) && !ancrageInterne(brut.url.trim())) return 'url non http(s)'
  if (!brut.dateSource?.trim()) return 'date manquante'
  if (!brut.citation?.trim()) return 'citation manquante'
  /**
   * Le minimum de 40 caracteres vise la PROSE d'un changelog : « nouvelle fonctionnalite » ne prouve
   * rien. Un candidat INTERNE prouve autrement — son ancrage `fichier:ligne` dit ou verifier, et la
   * citation est la ligne elle-meme. Or une ligne de code probante est souvent courte :
   * `const maintenant = Date.now()` fait 29 caracteres, et
   * une ligne d'enregistrement de canal IPC en fait 39. Appliquer le seuil de la prose a du code
   * refusait donc de vrais defauts pour un caractere manquant — constate sur le premier test de
   * bout en bout, avant que ce chemin ne serve.
   *
   * Le seuil interne reste NON NUL : une citation vide ne prouve rien, quelle que soit l'origine.
   */
  const minimum = ancrageInterne(brut.url.trim()) ? CITATION_MINIMUM_INTERNE : CITATION_MINIMUM
  if (brut.citation.trim().length < minimum) return 'citation trop courte'
  // Une nature ABSENTE est refusée plutôt que devinée : classer à la place du scout reviendrait à
  // décider d'après un titre, ce qui est exactement l'à-peu-près qu'on cherche à éviter.
  if (!brut.type?.trim()) return 'nature non precisee'
  return undefined
}

export interface Tri {
  retenus: CandidatVeille[]
  refuses: Refus[]
}

/**
 * Trie les candidats bruts d'une passe : ce qui entre, et ce qui est refusé AVEC sa raison.
 *
 * `deja` porte les clés des candidats déjà connus — la déduplication se fait donc contre TOUT l'historique
 * et pas seulement à l'intérieur de la passe, sinon un candidat écarté à la main reviendrait à chaque tour.
 */
export function trierCandidats(
  bruts: readonly CandidatBrut[],
  deja: ReadonlySet<string>,
  contexte: { maintenant: string; redigerPrompt: (candidat: CandidatBrut) => string }
): Tri {
  const retenus: CandidatVeille[] = []
  const refuses: Refus[] = []
  // Les clés vues DANS cette passe comptent aussi : un scout peut rendre deux fois la même entrée.
  const vues = new Set(deja)

  for (const brut of bruts) {
    const raison = premierRefus(brut)
    if (raison) {
      refuses.push({ raison, brut })
      continue
    }
    const cle = cleDedup(brut)
    const cles = clesCandidat(brut)
    if (cles.some((candidate) => vues.has(candidate))) {
      refuses.push({ raison: 'deja connu', brut })
      continue
    }
    for (const connue of cles) vues.add(connue)
    retenus.push({
      id: cle,
      concurrent: brut.concurrent!.trim(),
      titre: brut.titre!.trim(),
      url: brut.url!.trim(),
      dateSource: brut.dateSource!.trim(),
      citation: brut.citation!.trim(),
      ...(brut.langue?.trim() ? { langue: brut.langue.trim() } : {}),
      ...(bornerPertinence(brut.pertinence) !== undefined
        ? { pertinence: bornerPertinence(brut.pertinence) }
        : {}),
      type: natureDe(brut.type),
      ...(brut.what?.trim() ? { what: brut.what.trim() } : {}),
      ...(brut.why?.trim() ? { why: brut.why.trim() } : {}),
      ...(brut.how?.trim() ? { how: brut.how.trim() } : {}),
      prompt: contexte.redigerPrompt(brut),
      vuLe: contexte.maintenant,
      statut: 'nouveau'
    })
  }

  return { retenus, refuses }
}

/**
 * Lit un fichier du dépôt analysé par son chemin RELATIF (`src/main/x.ts`).
 * `undefined` = le fichier n'existe pas ; une EXCEPTION = illisible, donc état inconnu.
 */
export type LireSource = (cheminRelatif: string) => string | undefined

/** Ce que `audit-interne` écrit à la place d'un octet de contrôle pour garder la citation lisible. */
const MARQUE_OCTET_CONTROLE = '<octet de contrôle>'

/** Espaces, tabulations et fins de ligne ramenés à un seul blanc : une ré-indentation ne périme rien. */
function compacter(texte: string): string {
  return texte.replace(/\s+/g, ' ').trim()
}

/**
 * La ligne citée par un candidat ancré dans le code est-elle ENCORE dans son fichier ?
 *
 * Fichier absent → non : la ligne n'y est plus. La citation « lisible » d'un octet de contrôle est
 * coupée sur sa marque, et chaque morceau doit se retrouver dans le fichier.
 */
export function citationEncorePresente(
  candidat: Pick<CandidatVeille, 'url' | 'citation'>,
  lire: LireSource
): boolean {
  const contenu = lire(ancrageSansLigne(candidat.url.trim()))
  if (contenu === undefined) return false
  const texte = compacter(contenu)
  const morceaux = candidat.citation.split(MARQUE_OCTET_CONTROLE).map(compacter).filter(Boolean)
  return morceaux.length > 0 && morceaux.every((morceau) => texte.includes(morceau))
}

/**
 * La ligne où commence la citation AUJOURD'HUI, ou `undefined` si elle n'y est plus. Présente à
 * plusieurs endroits, c'est la plus proche de `ligneVue` : un ajout au-dessus décale de quelques lignes.
 */
function ligneActuelle(contenu: string, citation: string, ligneVue: number): number | undefined {
  const debut = citation.split(MARQUE_OCTET_CONTROLE).map(compacter).find(Boolean)
  if (!debut) return undefined
  const lignes = contenu.split('\n')
  if (compacter(lignes[ligneVue - 1] ?? '').includes(debut)) return ligneVue
  // Le texte de `compacter(contenu)`, avec la position où commence chaque ligne : une citation peut
  // s'étaler sur plusieurs lignes.
  let texte = ''
  const departs = lignes.map((brute) => {
    const ligne = compacter(brute)
    if (ligne && texte) texte += ' '
    const depart = texte.length
    texte += ligne
    return depart
  })
  let trouvee: number | undefined
  let rang = 0
  for (let pos = texte.indexOf(debut); pos >= 0; pos = texte.indexOf(debut, pos + 1)) {
    while (rang + 1 < departs.length && departs[rang + 1]! <= pos) rang += 1
    if (trouvee === undefined || Math.abs(rang + 1 - ligneVue) < Math.abs(trouvee - ligneVue))
      trouvee = rang + 1
  }
  return trouvee
}

/**
 * Le candidat avec le numéro de ligne d'aujourd'hui, à l'écran ET dans le message que « Prendre »
 * envoie. L'adresse date de la détection : quatre jours de commits suffisent à envoyer l'agent
 * plusieurs lignes à côté. L'identifiant ne porte pas de numéro de ligne, il ne bouge donc pas.
 */
function replacerLaLigne(candidat: CandidatVeille, lire: LireSource): CandidatVeille {
  const url = candidat.url.trim()
  if (!ancrageInterne(url)) return candidat
  const chemin = ancrageSansLigne(url)
  let contenu: string | undefined
  try {
    contenu = lire(chemin)
  } catch {
    return candidat
  }
  if (contenu === undefined) return candidat
  const ligneVue = Number(url.slice(chemin.length + 1))
  const ligne = ligneActuelle(contenu, candidat.citation, ligneVue)
  if (ligne === undefined || ligne === ligneVue) return candidat
  const actuelle = `${chemin}:${ligne}`
  // `(?!\d)` : corriger `x.ts:4` ne doit pas toucher `x.ts:42`.
  const ancienne = new RegExp(`${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`, 'g')
  return { ...candidat, url: actuelle, prompt: candidat.prompt.replace(ancienne, actuelle) }
}

/**
 * Classe « périmé » chaque CORRECTION ancrée dans le code dont la ligne citée a disparu du fichier.
 *
 * fix-ok: un candidat garde la citation figée au jour de sa détection. « La mise à jour propose
 * d'abord rebaser » (update-contract.ts, vu le 2026-09-22 à 11:40 UTC) a été corrigé trois heures
 * plus tard (191ab51d), et servi quand même le 2026-10-14 comme défaut à corriger — rien
 * ne relisait le fichier avant de le proposer.
 *
 * Appelé au moment de SERVIR le stock, jamais pour l'écrire : le statut humain reste sur disque, et
 * si la ligne revient (correctif annulé) le candidat redevient actif sans rien réparer. Un fichier
 * ILLISIBLE laisse le candidat tel quel — ne pas savoir n'est pas une preuve de correction. Les
 * ajouts et les candidats web ne sont pas touchés : seule une correction cite le code qui la fonde.
 */
export function classerPerimes(
  candidats: readonly CandidatVeille[],
  lire: LireSource
): CandidatVeille[] {
  const lus = new Map<string, string | undefined>()
  const lireUneFois: LireSource = (chemin) => {
    if (!lus.has(chemin)) lus.set(chemin, lire(chemin))
    return lus.get(chemin)
  }
  return candidats.map((candidat) => {
    if (candidat.type !== 'correction' || !ancrageInterne(candidat.url.trim())) return candidat
    try {
      return citationEncorePresente(candidat, lireUneFois)
        ? candidat
        : { ...candidat, statut: 'perime' as const }
    } catch {
      return candidat
    }
  })
}

/** Un passage de veille propose au plus ce nombre de pistes ; tout le reste se consulte à part. */
const PROPOSITIONS_MAXIMUM = 3

/** Au-delà, une piste restée sans choix est servie « périmée ». */
const AGE_MAXIMUM_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Un passage verse ses pistes Autowin en DEUX fois (le scout interne, puis l'audit du dépôt), à 39 s
 * au plus sur les 8 passages mesurés, et `dernierePasse` est réécrite à chacune. Un passage est donc
 * ce qui a été vu dans la demi-heure précédant la piste Autowin la plus récente.
 */
const DUREE_PASSAGE_MS = 30 * 60 * 1000

/** Lit chaque fichier UNE fois ; un échec de lecture est retenu lui aussi, et relevé à chaque appel. */
function memoriser(lire: LireSource): LireSource {
  const lus = new Map<string, () => string | undefined>()
  return (chemin) => {
    let relire = lus.get(chemin)
    if (!relire) {
      try {
        const contenu = lire(chemin)
        relire = () => contenu
      } catch (erreur) {
        relire = () => {
          throw erreur
        }
      }
      lus.set(chemin, relire)
    }
    return relire()
  }
}

/** L'instant où la piste a été vue ; `undefined` si la date est illisible ou dans le futur. */
function instantVu(candidat: CandidatVeille, maintenant: number): number | undefined {
  const vu = Date.parse(candidat.vuLe)
  return Number.isNaN(vu) || vu > maintenant ? undefined : vu
}

/**
 * Ce que la vue reçoit : le stock re-vérifié, et les 3 propositions du dernier passage.
 *
 * Tout est calculé à la lecture. Supprimer les vieilles pistes les ferait revenir comme neuves : la
 * déduplication se fait contre l'historique entier.
 *
 * Une piste déjà prise ou écartée GARDE sa place, avec le statut lu sur disque : sinon chaque choix
 * ferait remonter une quatrième piste et la liste ne se viderait jamais. Sans dépôt lisible, aucune
 * proposition : une piste non vérifiée ne doit pas passer pour vérifiée.
 */
export function servirCandidats(
  stock: readonly CandidatVeille[],
  lire: LireSource | undefined,
  maintenant: number
): { candidats: CandidatVeille[]; propositions: CandidatVeille[] } {
  const lecteur = lire && memoriser(lire)
  const candidats = lecteur ? stock.map((candidat) => replacerLaLigne(candidat, lecteur)) : stock
  const etatLigne = (candidat: CandidatVeille): 'presente' | 'absente' | 'inconnue' => {
    if (!lecteur || !ancrageInterne(candidat.url.trim())) return 'inconnue'
    try {
      return citationEncorePresente(candidat, lecteur) ? 'presente' : 'absente'
    } catch {
      return 'inconnue'
    }
  }
  const tropVieux = (candidat: CandidatVeille): boolean => {
    const vu = instantVu(candidat, maintenant)
    return candidat.statut === 'nouveau' && vu !== undefined && maintenant - vu > AGE_MAXIMUM_MS
  }

  const parLigne = lecteur ? classerPerimes(candidats, lecteur) : candidats
  const servis = parLigne.map((candidat): CandidatVeille => {
    const absente = etatLigne(candidat) === 'absente'
    const vieux = tropVieux(candidat)
    if (!absente && !vieux) return candidat
    return {
      ...candidat,
      ...(vieux ? { statut: 'perime' } : {}),
      blocage: absente ? 'ligne' : 'age'
    }
  })
  if (!lecteur) return { candidats: servis, propositions: [] }

  const internes = candidats.flatMap((candidat) => {
    const vu = instantVu(candidat, maintenant)
    return candidat.concurrent === 'Autowin OS' && vu !== undefined ? [{ candidat, vu }] : []
  })
  const dernier = internes.reduce((max, { vu }) => Math.max(max, vu), 0)
  const fichiers = new Set<string>()
  const propositions = internes
    .filter(({ vu }) => dernier - vu <= DUREE_PASSAGE_MS)
    .map(({ candidat }) => ({ candidat, ligne: etatLigne(candidat) }))
    .filter(
      ({ candidat, ligne }) =>
        candidat.statut !== 'nouveau' || (ligne === 'presente' && !tropVieux(candidat))
    )
    // Tri stable : à note égale, l'ordre du stock tranche. Non noté = en dernier, pas un zéro.
    .sort((a, b) => (b.candidat.pertinence ?? -1) - (a.candidat.pertinence ?? -1))
    .filter(({ candidat }) => {
      const fichier = ancrageSansLigne(candidat.url.trim())
      if (fichiers.has(fichier)) return false
      fichiers.add(fichier)
      return true
    })
    .slice(0, PROPOSITIONS_MAXIMUM)
    .map(({ candidat, ligne }): CandidatVeille =>
      ligne === 'absente' ? { ...candidat, blocage: 'ligne' } : candidat
    )
  return { candidats: servis, propositions }
}
