/**
 * DIRE qu'un travail fini n'a jamais été publié.
 *
 * Mesuré le 2026-08-23 : trois travaux terminés, testés et prouvés ont été perdus de vue le même
 * jour — un fond d'écran d'accueil, un correctif d'historique, un export Markdown. Chacun dormait
 * sur une branche `autowin/recovery/<id>` que personne n'a fusionnée, pendant que l'utilisateur
 * écrivait « T'as toujours pas fais le fond d'ecran de l'accueuil ». Le travail existait ; rien ne
 * le lui disait, et un run bloqué à la publication s'affiche en ROUGE — donc comme un échec.
 *
 * Ce message ne répare rien et n'accuse personne : il dit qu'il y a quelque chose à aller chercher,
 * et où. Un avertissement sans adresse n'est pas une information, c'est une inquiétude.
 */
import { langueCourante } from '../langue'
import { traduireChatPanneaux } from '../textes-ecrans/chat-panneaux'

export interface EntreeTravail {
  agentId: string
  travailNonPublie?: boolean
  fichiersNonPublies?: string[]
  dateNonPublie?: string
  /** Dossier du dépôt où le run a travaillé : pas forcément le projet de la conversation qui traite. */
  workspacePath?: string
  /** SHA de départ enregistré du run : la base de `git merge-base --is-ancestor`. */
  baseSha?: string
}

/**
 * Le nom SOUS lequel l'humain reconnait un travail. Le sujet du commit de secours repete l'UUID de
 * la copie -- verifie sur les 14 branches le 2026-08-23 -- donc il n'aide pas. Le fichier touche,
 * lui, se reconnait au premier coup d'oeil. A defaut, on retombe sur la branche : moins parlant,
 * mais toujours une adresse ou aller voir.
 */
function nommer(entree: EntreeTravail): string {
  const fichiers = entree.fichiersNonPublies ?? []
  const date = entree.dateNonPublie ? ` (${entree.dateNonPublie})` : ''
  if (!fichiers.length) return `autowin/recovery/${entree.agentId}`
  const premier = fichiers[0].split('/').pop() ?? fichiers[0]
  const reste = fichiers.length > 1 ? ` +${fichiers.length - 1}` : ''
  return `${premier}${reste}${date}`
}

/** Au-delà, le bandeau devient un mur que plus personne ne lit. */
const BRANCHES_CITEES = 3

export function messageTravailNonPublie(entrees: readonly EntreeTravail[]): string | null {
  const enAttente = entrees.filter((entree) => entree.travailNonPublie === true)
  if (!enAttente.length) return null

  /*
   * DEDOUBLONNER les exemples, pas le compte. Vu a l'ecran le 2026-08-23 : « brain-trace-spool.test.ts,
   * brain-trace-spool.test.ts, brain-trace-spool.ts » -- trois places, une seule information. Les
   * reprises d'un meme travail produisent plusieurs branches ; les montrer toutes gache le peu de
   * place disponible. Le TOTAL, lui, reste celui des branches reelles : c'est ce qu'il y a a aller
   * chercher, et le minorer serait mentir dans l'autre sens.
   */
  const vus = new Set<string>()
  const branches: string[] = []
  for (const entree of enAttente) {
    const nom = nommer(entree)
    if (vus.has(nom)) continue
    vus.add(nom)
    branches.push(nom)
    if (branches.length === BRANCHES_CITEES) break
  }
  const reste = enAttente.length - branches.length
  // Une phrase entière par cas : l'accord « a »/« ont » ne se traduit pas en morceaux.
  const langue = langueCourante()
  const valeurs = { n: enAttente.length, branches: branches.join(', '), reste }
  if (enAttente.length === 1) return traduireChatPanneaux('tnp.message.un', langue, valeurs)
  return traduireChatPanneaux(
    reste > 0 ? 'tnp.message.plusieursEtAutres' : 'tnp.message.plusieurs',
    langue,
    valeurs
  )
}

/** Au-delà, le prompt devient un mur : l'agent ira lire la liste complète lui-même. */
const TRAVAUX_CITES_DANS_LE_PROMPT = 12

/**
 * LE PROMPT que le bouton « Traiter » dépose dans une conversation neuve.
 *
 * POURQUOI il remplace l'ouverture d'une liste. L'utilisateur a cliqué « Traiter », lu la liste, et
 * demandé : « et après je fais quoi avec ça ? » — la question qui condamne l'ancien geste. La liste
 * montrait quatorze lignes et deux boutons par ligne sans dire ce qui était faisable. Un panneau qui
 * informe sans permettre d'agir ne fait que déplacer le problème sur l'utilisateur.
 *
 * Le prompt, lui, DÉLÈGUE : il donne l'inventaire, l'adresse de chaque travail, et l'état réel de la
 * question — y compris le fait qu'un simple réessai peut ne PAS suffire. Mesuré le 2026-08-24 : les
 * quatorze travaux de cette liste étaient tous refusés pour ascendance rompue, donc « Réintégrer »
 * échouait sur les quatorze, en silence. Le prompt demande donc un DIAGNOSTIC avant toute
 * republication, au lieu de promettre que ça va marcher.
 *
 * Il n'est PAS envoyé : l'utilisateur le lit et décide. Même règle que la vue Tickets, pour la même
 * raison — préparer un prompt qu'il ne voit pas serait inutile.
 */
export function promptTravauxNonPublies(entrees: readonly EntreeTravail[]): string | null {
  const enAttente = entrees.filter((entree) => entree.travailNonPublie === true)
  if (!enAttente.length) return null

  const lignes = enAttente.slice(0, TRAVAUX_CITES_DANS_LE_PROMPT).map((entree) => {
    const fichiers = entree.fichiersNonPublies ?? []
    const quoi = fichiers.length ? fichiers.join(', ') : '(fichiers inconnus)'
    const date = entree.dateNonPublie ? ` — ${entree.dateNonPublie}` : ''
    const depot = entree.workspacePath ? ` — dépôt ${entree.workspacePath}` : ''
    const base = entree.baseSha ? ` ; base ${entree.baseSha}` : ''
    return `- ${entree.agentId}${date}${depot} (piste : autowin/recovery/${entree.agentId}${base}) : ${quoi}`
  })
  const reste = enAttente.length - lignes.length
  /*
   * LE DÉPÔT EST NOMMÉ parce que la conversation neuve s'ouvre dans le PROJET ACTIF, pas dans celui
   * du run. Mesuré le 2026-11-21 : trois travaux d'un dépôt traités depuis une conversation posée
   * dans un autre — les trois pistes « n'existaient pas » là, et le SHA de départ, que ce prompt
   * exige de vérifier, n'était écrit nulle part.
   */
  const depotsNommes = enAttente.some((entree) => entree.workspacePath)

  /*
   * « TRAITER » LANCE `/git` — il ne redecrit pas la procedure.
   *
   * Ce prompt deroulait ses propres quatre etapes, ecrites a la main. Deux procedures existaient
   * donc pour le meme travail : celle-ci, redigee une fois et jamais eprouvee, et celle du skill
   * `salvage`, qui balaie TOUTES les cachettes (worktrees detaches, stashes, objets pendants,
   * branches non fusionnees), juge par CONTENU et non par le message, et exige un SHA consigne
   * avant toute suppression. Quand deux procedures se concurrencent, c'est la moins tenue qui gagne.
   *
   * `/git` ET NON PLUS `/salvage` (2026-10-29) : `/git` joue ce meme balayage et ce meme
   * tri par contenu PUIS publie vers la cible deduite et range les porteurs vides, SHA notes. Apres un
   * `/salvage`, l'utilisateur retapait « push main origin » a chaque fois ; le bouton s'arretait
   * donc a mi-chemin du geste qu'il voulait.
   *
   * L'INVOCATION DOIT ETRE EN TETE : `invokedSkillId` ne reconnait un skill qu'en debut de message,
   * et `/git` exige sa barre (`skill-nommee.ts`). Une mention au milieu du texte parlerait de /git
   * sans jamais le lancer — exactement le genre d'etiquette qui ment.
   *
   * Le prompt ne garde donc que ce que le skill NE PEUT PAS deviner : quels travaux attendent, et
   * ou ils vivent.
   */
  return [
    '/git',
    '',
    enAttente.length === 1
      ? '1 travail terminé n’a jamais été publié. Il n’arrive pas dans main.'
      : `${enAttente.length} travaux terminés n’ont jamais été publiés. Rien n’arrive dans main.`,
    'L’adresse donnée pour chacun est une PISTE, pas un fait : l’interface connaît son identifiant,',
    'pas l’endroit où son travail a survécu. VÉRIFIE-la (`git rev-parse --verify`) et, si la branche',
    'n’existe pas, cherche les autres cachettes puis DIS-le dans ta réponse — mesuré :',
    'la branche annoncée n’existait pas, le travail était dans une copie détachée, et personne ne l’a su.',
    ...(depotsNommes
      ? [
          'Chaque travail vit dans le dépôt nommé sur sa ligne, qui n’est pas forcément le dossier de',
          'cette conversation : lance tes commandes là-bas (`git -C <dépôt>`).'
        ]
      : []),
    '',
    ...lignes,
    ...(reste > 0 ? [`- … et ${reste} autres.`] : []),
    '',
    'DIAGNOSTIQUE l’ascendance avant de promettre une republication : une copie qui ne descend pas',
    'du SHA de départ enregistré ne pourra JAMAIS être reprise, quel que soit le nombre d’essais.',
    'Vérifie-le par `git merge-base --is-ancestor <baseSha> <HEAD de la branche de secours>`.',
    'Mesuré : les quatorze travaux réels étaient TOUS refusés pour cette raison — un',
    'prompt qui dirait « republie-les » enverrait l’agent contre un mur, quatorze fois. C’est la',
    'seule chose que le skill ne peut pas deviner : elle tient à la façon dont CE dépôt pose ses',
    'copies isolées.',
    '',
    'Republie ensuite ceux qui SONT publiables, et pour les autres dis pourquoi — fusion manuelle,',
    'abandon assumé, ou autre. L’ordre compte : diagnostiquer d’abord, republier après.',
    '',
    'Ne supprime AUCUNE branche `autowin/recovery/*` sans avoir consigné son SHA : c’est le seul',
    'endroit où ce travail existe encore.'
  ].join('\n')
}

/**
 * Un travail d'agent qui n'a pas rejoint la base. Vit ICI et non dans le composant : le type et son
 * libelle sont de la logique, pas du rendu.
 */
export interface TravailNonPublie {
  agentId: string
  date: string
  fichiers: string[]
}

/**
 * Le nom qu'un humain reconnait : ses fichiers. L'identifiant de copie ne dit rien a personne.
 *
 * Deplacee du composant : un fichier de composants qui exporte AUTRE CHOSE qu'un composant casse le
 * rechargement a chaud (`react-refresh`), et son test l'importait -- l'export etait donc necessaire,
 * seule sa place ne l'etait pas.
 */
export function libelleTravail(travail: TravailNonPublie): string {
  if (!travail.fichiers.length) return travail.agentId
  const premier = travail.fichiers[0]
  if (travail.fichiers.length === 1) return premier
  return traduireChatPanneaux('tnp.fichiersEnPlus', langueCourante(), {
    premier,
    n: travail.fichiers.length - 1
  })
}
