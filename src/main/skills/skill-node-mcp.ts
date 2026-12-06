import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import {
  OUTILS_NOEUD_SKILL,
  type LanceurCommandeSkill,
  type SpecCommandeSkill
} from './skill-node-tools'
import type { ExecutionEvidence } from '../providers/types'
import { sharedBrainRoot } from '../brain/brain-paths'

/**
 * Les outils d'un noeud SKILL, servis sur le canal NATIF du provider.
 *
 * POURQUOI CE MODULE EXISTE. La boucle a protocole texte (`skill-node-tools`) demande au modele
 * d'ecrire `<cmd>{...}</cmd>` dans sa reponse. Or un agent CLI possede DEJA son propre mecanisme
 * d'outils : il choisit le sien ou le notre selon le tour. Mesure sur deux runs reels du meme
 * prompt — un fil a emis `<cmd>` (outil execute), un fil a tente l'appel natif et a rendu
 * « No such tool available ». Un chemin qui marche une fois sur deux n'est pas un chemin, et
 * durcir le prompt pour « mieux convaincre » le modele revient a lutter contre son affordance
 * native — ce qui a deja echoue.
 *
 * CE QU'ON FAIT A LA PLACE : on pose les MEMES deux commandes sur le canal que le modele utilise
 * spontanement. Pour le CLI Claude, ce canal est MCP (`--mcp-config`). Le serveur vit DANS le
 * process principal — la ou le bus de commandes existe deja — donc il n'y a aucune IPC a inventer
 * et AUCUNE duplication de la liste blanche : deux definitions du meme perimetre divergeraient, et
 * c'est le genre d'ecart qui ne se voit qu'en production.
 *
 * MESURE AVANT ECRITURE (2026-08-20, probe jetable) : un serveur MCP `http` en loopback, declare via
 * `--mcp-config` et sous `--strict-mcp-config`, rend bien son temoin non devinable au CLI (exit 0) ;
 * et le MEME appel SANS `--mcp-config` rend « outil absent ». Le canal est donc verifie, et la
 * privation des huit phases du pipeline l'est aussi, avant la premiere ligne de ce fichier.
 *
 * LES GARANTIES, ET CE QUI LES PORTE :
 *  - `orchestrate` reste inatteignable. En MCP, « ne pas declarer l'outil » est une garantie plus
 *    FAIBLE qu'un refus explicite : le catalogue publie est ce qu'on expose, et un appel a un nom
 *    non publie n'est plus refuse par NOUS mais ignore par le client. On garde donc les deux : le
 *    filtre de publication ici, et le refus runtime du lanceur (`index.ts`) qui devient la barriere
 *    AUTORITAIRE. Un appel hors liste blanche recoit un refus BAVARD, jamais un silence.
 *  - Rien ne coupe un run. Outil en echec, arguments refuses, corps illisible : on rend un contenu
 *    d'erreur LISIBLE par le modele. Un refus muet ferait croire a l'agent qu'il a agi, ce qui est
 *    le pire defaut possible.
 *  - Le jeton est propre au serveur et exige a chaque requete : le port est en loopback, mais un
 *    port en loopback est joignable par TOUT process de la machine.
 */

/**
 * Les providers qui CONSOMMENT reellement `SendOptions.skillNodeTools`.
 *
 * Liste FERMEE, et doublee par un controle runtime — la lecon coute cher dans ce depot : elargir un
 * type sans elargir le controle qui le double compile parfaitement et echoue a l'execution. Le test
 * `skill-node-mcp.providers.test.ts` interroge CHAQUE adaptateur enregistre : tout provider present
 * ici doit prouver qu'il transporte l'option, et tout provider absent doit prouver qu'il ne la
 * transporte pas. Ajouter un nom ici sans l'implementer dans son adaptateur fait donc ROUGIR un test,
 * au lieu de servir un port inutile en silence.
 *
 * `codex` passe par `codex exec` et traduit l'option en `-c mcp_servers.*` (`optionsMcpCodex`) ;
 * ajoute le 2026-10-31. Son appel HTTP direct, lui, ne la porte pas : il ne reste que
 * pour un jeton Autowin deja present. `agy` passe par son relais ACP (`agy acp --stdio`) et
 * transmet `mcpServers` dans `session/new` (`optionsMcpAgy`). `gemini` et `kimi` spawnaient un CLI
 * sans drapeau MCP. Ouvrir un serveur pour eux reviendrait a annoncer
 * « outils natifs servis » sur un appel qui ne les recevra jamais — exactement le mensonge de trace
 * que ce chantier a corrige pour `describePrompt`.
 */
export const PROVIDERS_OUTILS_NATIFS: readonly string[] = ['claude', 'codex', 'agy']

/** Vrai si ce provider transporte les outils d'un noeud skill sur son canal natif. */
export function porteLesOutilsNatifs(provider: string): boolean {
  return PROVIDERS_OUTILS_NATIFS.includes(provider)
}

/** Nom du serveur cote client. Les outils apparaissent donc en `mcp__autowin__<commande>`. */
export const NOM_SERVEUR_MCP = 'autowin'

/**
 * Les versions MCP que ce serveur sert, la plus recente d'abord : celles du transport « Streamable
 * HTTP » a poignee de main `initialize` (2025-03-26 a 2025-11-25), ou `tools/list` et `tools/call`,
 * nos deux seules methodes, n'ont pas change. Recopiee de `SUPPORTED_PROTOCOL_VERSIONS` du SDK
 * TypeScript MCP (branche v1.x, `src/types.ts`), sans les versions du transport HTTP+SSE.
 *
 * Le protocole du 2026-07-28 n'y est PAS : il supprime `initialize` et exige a chaque requete des
 * metadonnees et des en-tetes que ce serveur ne lit pas. Le servir est un chantier a part ; d'ici la,
 * le client le sonde par `server/discover`, recoit -32601 et se replie sur `initialize` (mesure sur le
 * CLI Claude 2.1.323, qui propose alors 2025-11-25).
 */
const VERSIONS_SERVIES = ['2025-11-25', '2025-06-18', '2025-03-26'] as const

/**
 * La regle de negociation de la specification : la version proposee si on la sert, sinon notre plus
 * recente. Renvoyer une version qu'on ne sert pas ferait croire au client qu'on parle sa langue.
 */
function versionNegociee(proposee: unknown): string {
  return VERSIONS_SERVIES.find((version) => version === proposee) ?? VERSIONS_SERVIES[0]
}

/** Code JSON-RPC « methode inconnue ». */
const METHODE_INCONNUE = -32601

export interface ServeurOutilsNoeudSkill {
  /** URL a mettre dans `--mcp-config`. */
  readonly url: string
  /** Jeton attendu en en-tete `X-Autowin-Token`. */
  readonly jeton: string
  /** Le port reellement ouvert (0 demande a l'OS d'en choisir un libre). */
  readonly port: number
  /** Ce qu'on ecrit dans `--mcp-config`, deja au format attendu par le CLI. */
  configMcp(): string
  /** Les noms tels que le CLI les exposera — a passer a `--allowedTools`. */
  nomsExposes(): string[]
  /** Ferme le serveur. Idempotent : un run qui se termine deux fois ne doit pas jeter. */
  arreter(): Promise<void>
}

/** Un appel observe, pour la trace du run. Une capacite non tracee est une capacite non defendable. */
export interface AppelMcpObserve {
  outil: string
  refuse: boolean
  /** L'appel a-t-il ABOUTI au niveau du bus. Ne dit RIEN de l'issue metier — voir `issue`. */
  ok: boolean
  /**
   * L'ISSUE METIER, quand le resultat la porte. `ok` ne veut dire que « le transport a marche » :
   * mesure du 2026-08-20 sur le run, la trace affichait `remember : ok` alors que le
   * resultat contenait `{"stored": false, "detail": "refuse par le Brain : not found"}` — et
   * `brain_query : ok` pour un `{"found": false, "status": "invalid"}`. Un libelle qui dit « ok »
   * quand rien n'a ete ni ecrit ni lu est un faux vert dans l'artefact meme qui sert de preuve.
   */
  issue?: string
  /**
   * La note OUVERTE par `brain_read` (son argument `path`). Sans elle, la trace disait seulement
   * « brain_read : ok — trouve » : impossible de savoir QUELLES notes un nœud `think` lit, ni de
   * comparer ce choix à la liste de candidates qu'il avait reçue (constat du 2026-09-27).
   */
  cible?: string
  /** Longueur du texte (`knowledge`) rendu au nœud : ce qu'il a réellement reçu, pas ce qu'il cite. */
  caracteres?: number
  erreur?: string
}

/**
 * Extrait l'issue METIER d'un resultat de commande, quand il en porte une.
 *
 * Volontairement conservateur : on ne nomme que des champs OBSERVES dans les resultats reels
 * (`stored`, `found`, `status`, `detail`, `note`). Une commande dont le resultat ne porte aucun de
 * ces champs n'a pas d'issue a annoncer — mieux vaut ne rien dire que d'inventer un statut.
 */
export function issueMetier(donnees: unknown): string | undefined {
  if (!donnees || typeof donnees !== 'object' || Array.isArray(donnees)) return undefined
  const d = donnees as Record<string, unknown>
  const motif = typeof d.detail === 'string' ? d.detail : typeof d.note === 'string' ? d.note : ''
  if (d.stored === false) return `RIEN ECRIT${motif ? ` — ${motif}` : ''}`
  if (d.stored === true) return 'ecrit'
  if (d.found === false) return `RIEN TROUVE${motif ? ` — ${motif}` : ''}`
  if (d.found === true) return 'trouve'
  if (typeof d.status === 'string' && d.status !== 'ok') return `statut ${d.status}`
  return undefined
}

/**
 * Ce qu'un appel a LU : la note ouverte (`brain_read` seulement) et la longueur du texte rendu.
 * Même prudence que `issueMetier` : on ne mesure que les champs observés (`path`, `knowledge`).
 */
export function mesureAppel(
  nom: string,
  args: Record<string, unknown>,
  donnees: unknown
): Pick<AppelMcpObserve, 'cible' | 'caracteres'> {
  const mesure: Pick<AppelMcpObserve, 'cible' | 'caracteres'> = {}
  if (nom === 'brain_read' && typeof args.path === 'string' && args.path.trim()) {
    mesure.cible = args.path.trim()
  }
  if (donnees && typeof donnees === 'object' && !Array.isArray(donnees)) {
    const texte = (donnees as Record<string, unknown>).knowledge
    if (typeof texte === 'string') mesure.caracteres = texte.length
  }
  return mesure
}

/**
 * Le libellé de trace d'un appel natif : `outil natif <nom> (<phase>) : <état>[ — issue · cible · N car.]`.
 * Le préfixe est inchangé : `scripts/cdp-skill-node-brain-proof.mjs` le filtre par `startsWith`.
 */
/** Chemin comparable : séparateurs unifiés et répétitions écrasées (`\\serveur\x` ≡ `//serveur/x`). */
function cheminComparable(chemin: string): string {
  return chemin.replace(/[\\/]+/g, '/').replace(/\/$/, '')
}

/**
 * Les lectures DIRECTES du Brain d'une phase — `Read` d'une note, `Grep`/`Glob` sous sa racine —
 * rendues en lignes de trace, à côté de celles des outils natifs (`libelleAppelObserve`).
 *
 * Mesure du 2026-09-27 (`entreprise/<nom>/scripts/probe-think-brain.mts`, 5 tâches réelles) : un
 * nœud `think` ouvre les notes par `brain_read` MAIS AUSSI en lisant le fichier sous la racine du
 * Brain, comme `consigneCandidatesBrain` l'y autorise. Sur la tâche « heure dans une OPE de
 * l'application métier », la note qui
 * répondait n'a été lue QUE par `Read` : la trace « outil natif » n'en montrait rien.
 */
export function lecturesDirectesDuBrain(
  preuves: readonly ExecutionEvidence[] | undefined,
  racineBrain: string,
  phase: string
): string[] {
  const racine = cheminComparable(racineBrain.trim())
  if (!racine || !preuves?.length) return []
  const sousLaRacine = (chemin: string | undefined): string | undefined => {
    if (!chemin) return undefined
    const comparable = cheminComparable(chemin)
    if (comparable.toLowerCase() === racine.toLowerCase()) return '.'
    // Le séparateur final est exigé : `Brain-copie` ne passe pas pour `Brain`.
    if (!comparable.toLowerCase().startsWith(`${racine.toLowerCase()}/`)) return undefined
    return comparable.slice(racine.length + 1)
  }
  const lignes: string[] = []
  for (const preuve of preuves) {
    const etat = preuve.ok ? 'ok' : 'echec'
    const taille = preuve.outputChars ?? preuve.stdout?.length
    const car = taille !== undefined ? ` · ${taille} car.` : ''
    if (/^(?:Read|read_file|view_file)$/i.test(preuve.type)) {
      const note = sousLaRacine(preuve.path)
      if (note) lignes.push(`lecture directe Read (${phase}) : ${etat} — ${note}${car}`)
    } else if (
      /^(?:Grep|Glob|grep_search|find_in_files|find_by_name|list_dir|list_files)$/i.test(
        preuve.type
      )
    ) {
      // Sans dossier, un Glob peut porter le chemin complet dans son MOTIF (`//serveur/…/knowledge/**`).
      const dossier = preuve.searchPath
        ? sousLaRacine(preuve.searchPath)
        : sousLaRacine(preuve.pattern)
      if (dossier) {
        const motif = preuve.pattern ? `« ${preuve.pattern} » · ` : ''
        lignes.push(
          `recherche directe ${preuve.type} (${phase}) : ${etat} — ${motif}${dossier}${car}`
        )
      }
    }
  }
  return lignes
}

export function libelleAppelObserve(appel: AppelMcpObserve, phase: string): string {
  const etat = appel.refuse ? 'refuse' : appel.ok ? 'ok' : 'echec'
  const suite = [
    appel.issue,
    appel.cible,
    appel.caracteres !== undefined ? `${appel.caracteres} car.` : undefined
  ].filter((part): part is string => Boolean(part))
  return `outil natif ${appel.outil} (${phase}) : ${etat}${suite.length ? ` — ${suite.join(' · ')}` : ''}`
}

/**
 * Le schéma publié d'UN argument, sous-ensemble de JSON Schema. `CommandSpec.argsTypes` le déclare
 * quand le texte ne suffit pas : mesure (2026-10-31), tout partait en `string`, y
 * compris les nombres et les listes.
 */
export interface SchemaArgument {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  /** Absente, c'est le texte de `CommandSpec.args` qui part : aucune description à recopier. */
  description?: string
  minimum?: number
  maximum?: number
  maxLength?: number
  enum?: ReadonlyArray<string | number | boolean>
  items?: SchemaArgument
  properties?: Readonly<Record<string, SchemaArgument>>
  required?: readonly string[]
}

/** Ce qu'une commande PEUT déclarer en plus de `args`. Les deux champs sont indépendants. */
export interface DeclarationArguments {
  /** Précise un argument de `args` ; n'en crée aucun. Non déclaré, il reste en texte. */
  argsTypes?: Readonly<Record<string, SchemaArgument>>
  /** Présent : c'est LA liste des facultatifs, le mot `facultatif` n'est plus lu. */
  argsFacultatifs?: readonly string[]
}

/** Les annotations MCP d'un outil, recopiées de `CommandSpec.annotations`. */
export interface AnnotationsOutil {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

/**
 * Une spec telle que ce module la lit. Type STRUCTUREL local : `CommandSpec` vit dans `commands.ts`
 * (lot 6) et ne porte pas encore `argsTypes` ni `argsFacultatifs`.
 */
type SpecPubliee = SpecCommandeSkill & DeclarationArguments & { annotations?: AnnotationsOutil }

/**
 * Le schema d'entree d'un outil, COPIE de la spec de la commande.
 *
 * Le bus decrit ses arguments en francais (`{ question: 'la question, en langage naturel' }`) : on
 * ne reecrit pas cette description, on la transporte. C'est la lecon, ou un prompt
 * ecrit DE MEMOIRE annoncait `brain_query {"query": ...}` quand la commande attend `question` —
 * l'outil etait branche, teste, et strictement inutilisable. Les NOMS viennent donc de `args` seul.
 *
 * Sans `argsFacultatifs`, `required` est derive du MOT `facultatif`. La degradation est
 * volontairement dissymetrique : un argument exige a tort est simplement fourni par le modele, alors
 * qu'un argument oublie revient en refus NOMME que le modele peut lire et corriger. Mesure
 * 20 arguments sur 11 outils exiges a tort, d'ou la liste exacte quand elle est declaree.
 */
export function schemaEntree(
  args: Record<string, unknown>,
  { argsTypes, argsFacultatifs }: DeclarationArguments = {}
): {
  type: 'object'
  properties: Record<string, SchemaArgument>
  required: string[]
} {
  const properties: Record<string, SchemaArgument> = {}
  const required: string[] = []
  for (const [nom, description] of Object.entries(args ?? {})) {
    const texte = String(description)
    properties[nom] = { type: 'string', description: texte, ...argsTypes?.[nom] }
    // MARQUEUR EN TETE, pas sous-chaine : « obligatoire sauf si facultatif » contient le mot et
    // rendait l'argument optionnel — un argument REQUIS devenu optionnel en silence. Le bus ecrit
    // ses arguments facultatifs en commencant par le mot (« facultatif — … »), donc on l'ancre.
    // MARQUEUR EN TETE, pas sous-chaine : « obligatoire sauf si facultatif » contient le mot
    // et rendait l'argument optionnel — un argument REQUIS devenu optionnel en SILENCE.
    //
    // Aucune expression reguliere ici, deliberement : la premiere version portait un octet de
    // CONTROLE brut a la place de `` (0x08, invisible a la relecture), donc elle ne matchait
    // rien et TOUS les arguments devenaient requis. Ce depot documente deja cette classe de
    // defaut (`veille/audit-interne.ts` : « un octet de controle brut neutralise une expression
    // reguliere »). Une comparaison de chaine ne peut pas porter ce piege.
    const facultatif = argsFacultatifs
      ? argsFacultatifs.includes(nom)
      : texte.trimStart().toLowerCase().startsWith('facultatif')
    if (!facultatif) required.push(nom)
  }
  return { type: 'object', properties, required }
}

/** Les outils publies : la liste blanche, jamais le bus complet. */
/**
 * Plafond de taille d'un résultat d'outil que le CLI Claude met DANS la conversation.
 *
 * Sans déclaration, un résultat au-delà de ~50 000 caractères est remplacé par un renvoi vers un
 * fichier. Mesuré le 2026-09-27 sur le vrai CLI (`scripts/probe-brain-read-taille.mts`) : une note
 * de 120 000 caractères arrivait sous la forme « exceeds maximum allowed tokens. Output has been
 * saved to … ». Le champ et son maximum viennent de la documentation officielle
 * (https://code.claude.com/docs/en/mcp) : `_meta["anthropic/maxResultSizeChars"]`, « up to
 * 500,000 characters ». Au-delà, le renvoi fichier reste inévitable — d'où `enTexte` ci-dessous.
 */
export const PLAFOND_RESULTAT_OUTIL_CAR = 500_000

/**
 * Le PERIMETRE d'un serveur : quels noms il publie et sert, et comment il refuse le reste.
 *
 * Par defaut, celui d'un noeud skill (`OUTILS_NOEUD_SKILL`). Le chat passe le sien
 * (`chat-mcp.ts`), DERIVE du catalogue du bus — jamais une seconde liste ecrite a la main.
 */
export interface PerimetreOutils {
  readonly outils: readonly string[]
  /** Texte du refus d'un nom hors perimetre. */
  refus(nom: string): string
  /**
   * Vrai = les outils `readOnlyHint` de ce serveur tournent EN MÊME TEMPS. Absent = un par un : un
   * nouveau périmètre reste prudent tant que personne n'a vérifié ce qui lit ses appels (voir
   * `traiterMessageMcp`).
   */
  readonly lecturesSimultanees?: boolean
  /**
   * Plafond indicatif en octets UTF-8 pour les outils publiés dans `tools/list`. Au-delà de ~55 Ko,
   * `agy` 1.5 écarte silencieusement les plus gros outils (`plan_de_lots`, `task_create`,
   * `task_update`) ; borner les descriptions tout en gardant intacte toute la structure JSON Schema
   * (noms, types, `enum`, `properties`, `items`, `required`) garantit que les 60 outils passent.
   */
  readonly plafondSchemasOctets?: number
}

export const PERIMETRE_NOEUD_SKILL: PerimetreOutils = {
  // Sûr ici : ni carte ni trace causale, l'observateur reçoit une ligne qui porte sa
  // cible, et le compteur de notes ne compte que `remember`, qui n'est pas une lecture.
  lecturesSimultanees: true,
  // GETTER, pas une valeur : le cycle d'import skill-node-mcp -> skill-node-tools -> agent-pilot ->
  // chat-mcp -> skill-node-mcp fait lire OUTILS_NOEUD_SKILL avant son initialisation si on le copie
  // au chargement (mesure le 2026-10-02 sur 7cec6570 : TypeError « reading 'includes' »). Lu a
  // l'appel, le cycle est deja resolu.
  get outils() {
    return OUTILS_NOEUD_SKILL
  },
  refus: (nom) =>
    `REFUSÉ — \`${nom}\` est indisponible depuis un nœud de workflow. L'appel n'a pas eu lieu.`
}

function tronquerDescriptionSchema(texte: string, max: number): string {
  const propre = texte.replace(/\s+/g, ' ').trim()
  if (propre.length <= max) return propre
  if (max <= 1) return propre.slice(0, max)
  const coupe = propre.slice(0, max - 1)
  const dernierEspace = coupe.lastIndexOf(' ')
  const base = dernierEspace >= Math.floor(max * 0.6) ? coupe.slice(0, dernierEspace) : coupe
  return `${base.replace(/[.,;:—–-]+$/u, '').trimEnd()}…`
}

function compacterNoeudSchema(
  schema: SchemaArgument,
  bornes: { parentStructure?: number; feuille?: number; imbrique?: number },
  niveau: number
): SchemaArgument {
  const structure = Boolean(schema.properties || schema.items?.properties)
  const limite =
    niveau > 0
      ? bornes.imbrique
      : structure
        ? bornes.parentStructure
        : bornes.feuille
  const next: SchemaArgument = { ...schema }
  if (typeof next.description === 'string' && limite !== undefined) {
    next.description = tronquerDescriptionSchema(next.description, limite)
  }
  if (next.properties) {
    next.properties = Object.fromEntries(
      Object.entries(next.properties).map(([cle, val]) => [
        cle,
        compacterNoeudSchema(val, bornes, niveau + 1)
      ])
    )
  }
  if (next.items) {
    next.items = compacterNoeudSchema(next.items, bornes, niveau + 1)
  }
  return next
}

function tailleJsonOutils(outils: readonly unknown[]): number {
  return Buffer.byteLength(JSON.stringify(outils), 'utf8')
}

function compacterOutilsPublies<
  T extends {
    name: string
    description: string
    inputSchema: ReturnType<typeof schemaEntree>
    annotations?: AnnotationsOutil
    _meta: { 'anthropic/maxResultSizeChars': number }
  }
>(outils: T[], plafondOctets: number): T[] {
  if (plafondOctets <= 0 || tailleJsonOutils(outils) <= plafondOctets) return outils
  const passes: Array<{
    descOutil?: number
    parentStructure?: number
    feuille?: number
    imbrique?: number
  }> = [
    { parentStructure: 160 },
    { descOutil: 220, parentStructure: 120, feuille: 130 },
    { descOutil: 140, parentStructure: 90, feuille: 85, imbrique: 70 },
    { descOutil: 90, parentStructure: 60, feuille: 55, imbrique: 40 },
    { descOutil: 50, parentStructure: 40, feuille: 35, imbrique: 25 }
  ]
  let courant = outils
  for (const passe of passes) {
    courant = courant.map((outil) => ({
      ...outil,
      description:
        passe.descOutil !== undefined
          ? tronquerDescriptionSchema(outil.description, passe.descOutil)
          : outil.description,
      inputSchema: {
        ...outil.inputSchema,
        properties: Object.fromEntries(
          Object.entries(outil.inputSchema.properties).map(([cle, prop]) => [
            cle,
            compacterNoeudSchema(prop, passe, 0)
          ])
        )
      }
    }))
    if (tailleJsonOutils(courant) <= plafondOctets) return courant
  }
  return courant
}

export function outilsPublies(
  lanceur: LanceurCommandeSkill,
  perimetre: PerimetreOutils = PERIMETRE_NOEUD_SKILL
): Array<{
  name: string
  description: string
  inputSchema: ReturnType<typeof schemaEntree>
  annotations?: AnnotationsOutil
  _meta: { 'anthropic/maxResultSizeChars': number }
}> {
  const publies = specsDuCatalogue(lanceur)
    .filter((s) => perimetre.outils.includes(s.name))
    .map((s) => ({
      name: s.name,
      description: s.description,
      inputSchema: schemaEntree(s.args, s),
      // `readOnlyHint` fait tourner les appels ensemble ; lui et `idempotentHint` autorisent le
      // client à rejouer une fois un appel coupé (https://code.claude.com/docs/en/mcp, « Mark tools
      // that are safe to call twice »). Sans annotation, il garde son défaut prudent : rien à inventer.
      ...(s.annotations ? { annotations: s.annotations } : {}),
      _meta: { 'anthropic/maxResultSizeChars': PLAFOND_RESULTAT_OUTIL_CAR }
    }))
  return perimetre.plafondSchemasOctets
    ? compacterOutilsPublies(publies, perimetre.plafondSchemasOctets)
    : publies
}

function specsDuCatalogue(lanceur: LanceurCommandeSkill): readonly SpecPubliee[] {
  return lanceur.catalogue?.() ?? []
}

/**
 * LES LECTURES D'UN SERVEUR PASSENT UNE PAR UNE, sauf `lecturesSimultanees` (2026-10-31).
 *
 * `readOnlyHint` fait arriver les lectures d'un même message ENSEMBLE. Mesure en vrai sur quatre
 * appels croisés : cartes du fil (par `actionId`), compteur de commandes en vol, bilan des échecs et
 * dédoublonnage `cleAppelNatif` restent justes. La TRACE, elle, se trompait : `run-pilot-chat.ts`
 * rattachait chaque événement au PRÉCÉDENT, et l'Observatoire (`resultOfCall`, `appelsDeLOutil`)
 * donnait chaque résultat à la dernière commande ouverte : a.md sans résultat, b.md avec les deux notes.
 *
 * Le chat a levé sa file : `run-pilot-chat.ts` rattache le `result` à SA `command`,
 * `appelsDeLOutil` apparie par action, et `chat-mcp.ts` pose `lecturesSimultanees: true`. Un serveur
 * sans ce drapeau garde la file : le client met en attente ce qu'il aurait lancé en série, on perd
 * le gain de vitesse, rien d'autre. Seules les lectures attendent, parce que seule l'annotation les rend
 * simultanées : `chat_send` et `verify` ne bloquent donc jamais une lecture, ni l'inverse.
 */
const filesDeLectures = new WeakMap<LanceurCommandeSkill, Promise<unknown>>()

function aTourDeRole<T>(lanceur: LanceurCommandeSkill, appel: () => Promise<T>): Promise<T> {
  const tour = (filesDeLectures.get(lanceur) ?? Promise.resolve()).then(appel)
  // Un appel qui jette ne retient pas les suivants : l'erreur reste à celui qui attend `tour`.
  filesDeLectures.set(
    lanceur,
    tour.catch(() => undefined)
  )
  return tour
}

/**
 * Met un resultat en texte, ENTIER. Il etait coupe a 4 000 caracteres jusqu'au 2026-09-27 : une
 * note ouverte par `brain_read` arrivait amputee. Regle de l'utilisateur : pas de budget, on
 * recupere le necessaire — c'est le noeud qui choisit ce qu'il ouvre.
 *
 * Une note TROUVÉE part en texte brut, lignes intactes, et non en JSON : le JSON échappait chaque
 * retour à la ligne, si bien qu'une note trop grosse pour la conversation atterrissait dans un
 * fichier d'UNE seule ligne (« 121 713 characters across 1 line »), que `Read` ne sait pas lire.
 * Sans contenu (introuvable, panne), le JSON reste : c'est lui qui porte le statut et la note.
 */
/**
 * Ce que reçoit le modèle quand un résultat dépasse le plafond : la taille RÉELLE et le chemin du
 * fichier de la note, qu'il lit par morceaux ou fouille. Sans ce renvoi, le CLI rangeait le
 * résultat dans un `.json` où le texte tenait sur une seule ligne de 625 000 caractères (mesuré le
 * 2026-09-27), que ni `Read` ni `Grep` ne savent exploiter. Le fichier `.md` d'origine a ses lignes.
 */
function renvoiNoteTropGrande(nom: string, args: Record<string, unknown>, taille: number): string {
  const chemin = typeof args.path === 'string' ? args.path.trim().replace(/\\/g, '/') : ''
  const racine = sharedBrainRoot().replace(/\\/g, '/').replace(/\/+$/, '')
  // Casse ignorée, comme `lecturesDirectesDuBrain` : `//serveur/partage/…` est déjà sous `\\serveur\contoso\…`.
  const dejaSousLaRacine = cheminComparable(chemin)
    .toLowerCase()
    .startsWith(`${cheminComparable(racine).toLowerCase()}/`)
  const fichier = chemin ? (dejaSousLaRacine ? chemin : `${racine}/${chemin}`) : ''
  return [
    `RÉSULTAT TROP GRAND POUR ARRIVER EN UNE FOIS : ${taille} caractères, au-delà des ` +
      `${PLAFOND_RESULTAT_OUTIL_CAR} qu'un outil peut transmettre dans la conversation.`,
    fichier
      ? `La note est intacte sur le disque : ${fichier}. Lis-la par morceaux (Read avec offset et ` +
        `limit) ou fouille-la (Grep) plutôt que de la rouvrir par ${nom}.`
      : `Précise ta demande : ${nom} ne peut pas rendre ce résultat en entier.`
  ].join('\n')
}

/** Ce que le modele lira d'un resultat — exporte pour que le chat le borne sur le MEME texte. */
export function resultatEnTexte(valeur: unknown): string {
  return enTexte(valeur)
}

function enTexte(valeur: unknown): string {
  if (typeof valeur === 'string') return valeur
  const savoir =
    valeur && typeof valeur === 'object' && !Array.isArray(valeur)
      ? (valeur as Record<string, unknown>).knowledge
      : undefined
  if (typeof savoir === 'string' && savoir.trim()) return savoir
  return JSON.stringify(valeur ?? null)
}

/**
 * Traite un message JSON-RPC. Extrait du transport pour etre testable SANS ouvrir de port : un test
 * qui doit ouvrir un socket finit par ne plus etre joue.
 */
export async function traiterMessageMcp(
  message: {
    jsonrpc?: string
    method?: string
    id?: unknown
    params?: { name?: string; arguments?: unknown; protocolVersion?: unknown; _meta?: unknown }
  },
  lanceur: LanceurCommandeSkill,
  observer?: (appel: AppelMcpObserve) => void,
  perimetre: PerimetreOutils = PERIMETRE_NOEUD_SKILL
): Promise<{ statut: number; corps?: unknown }> {
  const id = message.id
  const repondre = (result: unknown): { statut: number; corps: unknown } => ({
    statut: 200,
    corps: { jsonrpc: '2.0', id, result }
  })
  switch (message.method) {
    case 'initialize':
      return repondre({
        protocolVersion: versionNegociee(message.params?.protocolVersion),
        capabilities: { tools: {} },
        serverInfo: { name: NOM_SERVEUR_MCP, version: '1.0.0' }
      })
    case 'tools/list':
      return repondre({ tools: outilsPublies(lanceur, perimetre) })
    case 'tools/call': {
      const nom = String(message.params?.name ?? '')
      const argsBruts = message.params?.arguments ?? {}
      /**
       * Les arguments sont VALIDES, pas seulement castes. Un client MCP peut envoyer une chaine, un
       * nombre ou un tableau : JSON valide, mais pas un objet. Le cast passait la valeur telle quelle
       * au bus, en violant son contrat a cette frontiere precise — et ce module revendique justement
       * le refus BAVARD plutot que la robustesse accidentelle de l'appelant.
       */
      if (typeof argsBruts !== 'object' || argsBruts === null || Array.isArray(argsBruts)) {
        observer?.({ outil: nom, refuse: false, ok: false, erreur: 'arguments invalides' })
        return repondre({
          content: [
            {
              type: 'text',
              text: `ÉCHEC — arguments invalides pour \`${nom}\` : un objet est attendu.`
            }
          ],
          isError: true
        })
      }
      const args = argsBruts as Record<string, unknown>
      /**
       * PREMIERE barriere : on ne sert que ce qu'on publie. Le refus est BAVARD — il nomme la
       * commande — parce qu'un agent qui ne comprend pas son refus le retente a l'identique.
       */
      if (!perimetre.outils.includes(nom)) {
        observer?.({ outil: nom, refuse: true, ok: false })
        return repondre({
          content: [{ type: 'text', text: perimetre.refus(nom) }],
          isError: true
        })
      }
      try {
        const lecture = specsDuCatalogue(lanceur).find((s) => s.name === nom)?.annotations
          ?.readOnlyHint
        const executer = (): ReturnType<LanceurCommandeSkill['exec']> => lanceur.exec(nom, args)
        const resultat = await (lecture === true && !perimetre.lecturesSimultanees
          ? aTourDeRole(lanceur, executer)
          : executer())
        const texte = resultat.ok ? enTexte(resultat.data) : ''
        const renvoi =
          resultat.ok && texte.length > PLAFOND_RESULTAT_OUTIL_CAR
            ? renvoiNoteTropGrande(nom, args, texte.length)
            : undefined
        const issue = renvoi
          ? `trop grande pour la conversation (${texte.length} car.) — renvoyée vers son fichier`
          : issueMetier(resultat.data)
        observer?.({
          outil: nom,
          refuse: false,
          ok: resultat.ok,
          ...(issue ? { issue } : {}),
          ...mesureAppel(nom, args, resultat.data),
          ...(resultat.error ? { erreur: resultat.error } : {})
        })
        /*
         * UNE CAPTURE ATTEINT LE MODELE. `desktop_observe` rend son image en piece jointe : sur le
         * chemin `<cmd>`, le pilote la joint au message suivant. Par ce canal, il n'y a pas de
         * message suivant — sans ce bloc `image`, le modele « observait » l'ecran sans le voir.
         */
        const images = (resultat.attachments ?? [])
          .filter((piece) => piece.kind === 'image' && piece.content)
          .map((piece) => ({ type: 'image', data: piece.content, mimeType: piece.mimeType }))
        return repondre({
          content: [
            {
              type: 'text',
              text: resultat.ok
                ? (renvoi ?? texte)
                : `ÉCHEC — ${resultat.error ?? 'raison inconnue'}`
            },
            ...images
          ],
          isError: !resultat.ok
        })
      } catch (error) {
        // Un outil qui jette est une information pour le modele, pas une raison d'arreter le run.
        const erreur = error instanceof Error ? error.message : String(error)
        observer?.({ outil: nom, refuse: false, ok: false, erreur })
        return repondre({
          content: [{ type: 'text', text: `ÉCHEC — ${erreur}` }],
          isError: true
        })
      }
    }
    case 'ping':
      if (typeof id === 'undefined') return { statut: 202 }
      return repondre({})
    default:
      // Notification (aucun `id`) : rien a rendre, et surtout pas une erreur.
      if (typeof id === 'undefined') return { statut: 202 }
      /*
       * Une methode inconnue est une ERREUR, jamais un succes vide : un `{}` a `server/discover`
       * annoncait un serveur moderne sans aucune version. En HTTP 200 et non 404 : au protocole du
       * 2026-07-28, un 404 portant -32601 designe un serveur moderne, ce que ce serveur n'est pas.
       */
      return {
        statut: 200,
        corps: {
          jsonrpc: '2.0',
          id,
          error: { code: METHODE_INCONNUE, message: `Method not found: ${message.method ?? ''}` }
        }
      }
  }
}

/**
 * Motif de refus d'une requête qui ne vient pas d'un programme du poste, ou `undefined`.
 *
 * risque 1 du cadrage du point d'entrée local : une page web peut viser un port local.
 * Un navigateur pose toujours `Origin` sur un POST ; une page servie par rebond DNS parle à
 * 127.0.0.1 sous SON nom de domaine, donc avec un `Host` étranger. Le jeton protège déjà, ceci
 * ferme la porte AVANT lui (même logique que l'exigence de vérifier `Origin` de la spécification
 * MCP « Streamable HTTP »).
 */
export function refusRequeteNonLocale(
  entetes: Record<string, string | string[] | undefined>,
  port: number
): string | undefined {
  if (entetes.origin !== undefined) return 'requête de navigateur refusée (en-tête Origin)'
  const host = String(entetes.host ?? '').toLowerCase()
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
    return 'en-tête Host refusé : seule la machine locale est servie'
  return undefined
}

/**
 * Ouvre le serveur d'outils d'un run. `port: 0` laisse l'OS choisir : deux runs simultanes ne
 * doivent pas se disputer un port fixe.
 */
export async function demarrerServeurOutilsNoeudSkill(
  lanceur: LanceurCommandeSkill,
  options: {
    port?: number
    observer?: (appel: AppelMcpObserve) => void
    perimetre?: PerimetreOutils
    /**
     * Refuser (403) toute requête de navigateur (`Origin`) ou au `Host` étranger. Activé par le
     * point d'entrée local, ouvert toute la vie de l'app ; les serveurs d'un seul envoi au modèle
     * ne l'activent pas (Périmètre de la demande).
     */
    refuserRequetesNonLocales?: boolean
  } = {}
): Promise<ServeurOutilsNoeudSkill> {
  const jeton = randomUUID()
  const perimetre = options.perimetre ?? PERIMETRE_NOEUD_SKILL
  // Connu après `listen` ; les requêtes n'arrivent qu'après.
  let portEcoute = 0
  const serveur: Server = createServer((req, res) => {
    let brut = ''
    req.on('data', (c) => (brut += c))
    req.on('end', () => {
      const refus = options.refuserRequetesNonLocales
        ? refusRequeteNonLocale(req.headers, portEcoute)
        : undefined
      if (refus) {
        res.writeHead(403).end(refus)
        return
      }
      if (req.headers['x-autowin-token'] !== jeton) {
        // Un port en loopback est joignable par tout process de la machine : le jeton n'est pas
        // decoratif.
        res.writeHead(401).end('jeton invalide')
        return
      }
      // fix-ok: cause mesurée — le CLI 2.1.323 ouvre un GET (flux d'événements) après `initialize` ;
      // sans ce refus, son corps vide passait pour une notification (202) et un `{}` répondait à
      // `server/discover`. La spécification veut 405 pour un flux qu'on n'offre pas.
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' }).end()
        return
      }
      let message: Record<string, unknown>
      try {
        message = JSON.parse(brut || '{}')
      } catch {
        res.writeHead(400).end('json illisible')
        return
      }
      void traiterMessageMcp(message, lanceur, options.observer, perimetre)
        .then(({ statut, corps }) => {
          if (typeof corps === 'undefined') {
            res.writeHead(statut).end()
            return
          }
          const texte = JSON.stringify(corps)
          res.writeHead(statut, {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(texte)
          })
          res.end(texte)
        })
        .catch(() => {
          // Meme ici, on ne laisse pas la requete pendre : un client qui attend indefiniment
          // ferait durer la phase jusqu'au plafond du provider.
          res.writeHead(500).end('erreur interne')
        })
    })
  })
  await new Promise<void>((resolve, reject) => {
    serveur.once('error', reject)
    serveur.listen(options.port ?? 0, '127.0.0.1', () => resolve())
  })
  const adresse = serveur.address()
  const port = typeof adresse === 'object' && adresse ? adresse.port : 0
  portEcoute = port
  const url = `http://127.0.0.1:${port}/mcp`
  return {
    url,
    jeton,
    port,
    configMcp: () =>
      JSON.stringify({
        mcpServers: {
          [NOM_SERVEUR_MCP]: { type: 'http', url, headers: { 'X-Autowin-Token': jeton } }
        }
      }),
    nomsExposes: () =>
      outilsPublies(lanceur, perimetre).map((o) => `mcp__${NOM_SERVEUR_MCP}__${o.name}`),
    arreter: () =>
      new Promise<void>((resolve) => {
        if (!serveur.listening) return resolve()
        serveur.close(() => resolve())
      })
  }
}
