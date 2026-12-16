import { join } from 'node:path'
import { ensureAutowinAppData } from '../app/app-data'
import { readDurableJson, writeDurableJson } from '../fichiers/durable-json'
import { ALL_ROLES, type Role, type RoleBinding } from '../profil/roles'
import type { PipelinePhase } from '../skills/skill-pipeline'
import { graphDefects, graphFromPhases, type WorkflowGraph } from './workflow-graph'
import { DEFAULT_WORKFLOWS } from './workflow-defaults'
import { isRecord as isPlainObject } from '../../shared/is-record'

/**
 * Sème le catalogue livré d'origine, UNE SEULE FOIS, quand aucun fichier n'existe encore.
 *
 * Une vue vide ne s'utilise pas : composer un graphe depuis une page blanche demande de connaître
 * les phases, les personas et les bornes de retour — c'est-à-dire tout ce que ces exemples montrent.
 * Le geste est explicite et séparé de la LECTURE : `loadWorkflowProfiles` ne doit jamais inventer du
 * contenu, sinon un fichier vidé volontairement se repeuplerait tout seul au prochain démarrage.
 */
export function seedDefaultWorkflows(path = workflowProfilesPath()): WorkflowProfilesFile {
  const charge = loadWorkflowProfiles(path)
  const actuel = migrerChantierSansTerrain(
    migrerExplorationSansVeilleExterne(migrateLegacyProviderLockedDefaults(charge))
  )
  // Semé une fois, tracé par MARQUEUR et non par l'existence du fichier : une installation qui
  // possédait déjà un profil n'aurait JAMAIS reçu le catalogue (constaté en réel — un seul profil
  // présent, six livrés invisibles). Le marqueur permet aussi de ne pas ressusciter au démarrage
  // suivant ce que l'utilisateur a délibérément supprimé.
  //
  // Le marqueur seul ne suffisait plus le jour où le catalogue a GRANDI (2026-10-22) :
  // une installation déjà semée ne recevait jamais un workflow livré après coup. On retient donc
  // QUELS workflows livrés ont déjà été proposés — chacun l'est une fois, et un workflow supprimé
  // ne revient pas. Un fichier semé avant ce suivi a reçu le catalogue d'alors : on le présume.
  const proposes = new Set(actuel.seededIds ?? (actuel.seeded ? CATALOGUE_AVANT_SUIVI_PAR_ID : []))
  const aProposer = DEFAULT_WORKFLOWS.filter((p) => !proposes.has(p.id))
  if (actuel.seeded && actuel.seededIds && aProposer.length === 0) {
    if (actuel !== charge) saveWorkflowProfiles(actuel, path)
    return actuel
  }
  const connus = new Set(actuel.profiles.map((p) => p.id))
  const fichier: WorkflowProfilesFile = {
    ...actuel,
    seeded: true,
    seededIds: [...new Set([...proposes, ...DEFAULT_WORKFLOWS.map((p) => p.id)])],
    profiles: [
      ...actuel.profiles,
      ...aProposer.filter((p) => !connus.has(p.id)).map((profile) => ({ ...profile }))
    ]
  }
  saveWorkflowProfiles(fichier, path)
  return fichier
}

/**
 * Le catalogue livré tel qu'il était quand seul le marqueur `seeded` existait. Un fichier semé à
 * cette époque l'a reçu en entier : ce qui en manque a été SUPPRIMÉ par l'utilisateur, et ne doit
 * pas revenir. Liste figée exprès — elle décrit le passé, elle ne suit pas `DEFAULT_WORKFLOWS`.
 */
const CATALOGUE_AVANT_SUIVI_PAR_ID = [
  'eclair',
  'correctif',
  'feature',
  'chantier-autowin',
  'panel-critique',
  'exploration',
  'remake'
]

/** Description d'Exploration semée avant l'ajout de l'angle « externe ». */
const DESCRIPTION_EXPLORATION_SANS_VEILLE =
  'On ne sait pas encore quoi faire. Quatre éclaireurs aux angles décorrélés, puis un cadrage, puis on garde la décision. Aucun build : le but est de décider.'

/**
 * Piste 6 : l'angle « externe » (web daté) a rejoint les éclaireurs d'Exploration. Le
 * catalogue n'est semé qu'une fois : sans cette migration, une installation existante garderait les
 * quatre angles d'avant. Seule l'empreinte EXACTE de l'ancien défaut est remplacée ; un Exploration
 * modifié par l'utilisateur reste tel quel.
 */
function migrerExplorationSansVeilleExterne(file: WorkflowProfilesFile): WorkflowProfilesFile {
  const courant = DEFAULT_WORKFLOWS.find((candidate) => candidate.id === 'exploration')
  if (!courant?.graph) return file
  const ancien: WorkflowProfile = {
    ...courant,
    description: DESCRIPTION_EXPLORATION_SANS_VEILLE,
    graph: {
      ...courant.graph,
      nodes: courant.graph.nodes.map((node) =>
        node.phase === 'scout' && node.agents
          ? { ...node, agents: node.agents.filter((agent) => agent.persona !== 'externe') }
          : node
      )
    }
  }
  // fix-ok: comparer le TEXTE JSON faisait dependre la mise a jour de l'ordre des champs (test
  // rouge sur le meme Exploration ecrit dans l'ordre inverse) ; on compare donc le CONTENU.
  const empreinte = empreinteCanonique(ancien)
  let changed = false
  const profiles = file.profiles.map((profile) => {
    if (profile.id !== 'exploration') return profile
    if (empreinteCanonique(profile) !== empreinte) {
      const angles = profile.graph?.nodes.flatMap((node) => node.agents ?? []) ?? []
      if (!angles.some((agent) => agent.persona === 'externe'))
        console.log(
          "[workflows] Exploration modifié par l'utilisateur : la veille externe (angle web) n'y est pas ajoutée"
        )
      return profile
    }
    changed = true
    return { ...courant }
  })
  return changed ? { ...file, profiles } : file
}

/** Description du Chantier Autowin semé quand il jouait encore `terrain` (avant le 2026-10-15). */
const DESCRIPTION_CHANTIER_AVEC_TERRAIN =
  'Une mission menée de bout en bout : charger le contexte, découvrir, cadrer, préparer le terrain, construire, nettoyer, faire juger et capitaliser. Un refus repart au build, toujours via clean.'

/**
 * `terrain` a quitté le Chantier Autowin le 2026-10-15 : sa seule règle propre (une preuve qui
 * reproduit ce que voit l'utilisateur, sur un artefact plus récent que la source) a rejoint le
 * réflexe 2 de la constitution. Mesuré au banc « Snake à écrans » : frame → terrain → build coûtait
 * 1,21 $ contre 0,94 $ sans terrain, pour la même note 26/26 (skills/terrain/SKILL.md).
 * Le catalogue n'est semé qu'une fois : sans cette migration, une installation existante garderait
 * terrain. Seule l'empreinte EXACTE de l'ancien défaut est remplacée ; un Chantier modifié reste tel quel.
 */
function migrerChantierSansTerrain(file: WorkflowProfilesFile): WorkflowProfilesFile {
  const courant = DEFAULT_WORKFLOWS.find((candidate) => candidate.id === 'chantier-autowin')
  if (!courant?.graph) return file
  const ancien: WorkflowProfile = {
    ...courant,
    description: DESCRIPTION_CHANTIER_AVEC_TERRAIN,
    graph: {
      ...courant.graph,
      nodes: courant.graph.nodes.flatMap((node) =>
        node.id === 'frame-1' ? [node, { id: 'terrain-1', phase: 'terrain' as const }] : [node]
      ),
      edges: courant.graph.edges.flatMap((edge) =>
        edge.from === 'frame-1' && edge.to === 'build-1'
          ? [
              { from: 'frame-1', to: 'terrain-1', when: 'always' as const },
              { from: 'terrain-1', to: 'build-1', when: 'always' as const }
            ]
          : [edge]
      )
    }
  }
  const empreinte = empreinteCanonique(ancien)
  let changed = false
  const profiles = file.profiles.map((profile) => {
    if (profile.id !== 'chantier-autowin') return profile
    if (empreinteCanonique(profile) !== empreinte) {
      if (profile.graph?.nodes.some((node) => node.phase === 'terrain'))
        console.log(
          "[workflows] Chantier Autowin modifié par l'utilisateur : son étape terrain n'est pas retirée"
        )
      return profile
    }
    changed = true
    return { ...courant }
  })
  return changed ? { ...file, profiles } : file
}

/** Le contenu d'un profil, independant de l'ordre de ses champs (l'ordre des listes compte). */
function empreinteCanonique(valeur: unknown): string {
  const trier = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(trier)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((cle) => [cle, trier((v as Record<string, unknown>)[cle])])
          )
        : v
  return JSON.stringify(trier(valeur))
}

/** Migre uniquement l'empreinte exacte des anciens profils livres qui imposaient Claude. */
function migrateLegacyProviderLockedDefaults(file: WorkflowProfilesFile): WorkflowProfilesFile {
  let changed = false
  const profiles = file.profiles.map((profile) => {
    const current = DEFAULT_WORKFLOWS.find((candidate) => candidate.id === profile.id)
    if (!current?.graph) return profile
    const legacy: WorkflowProfile = {
      ...current,
      graph: {
        ...current.graph,
        nodes: current.graph.nodes.map((node) => ({
          ...node,
          ...(node.agents
            ? { agents: node.agents.map((agent) => ({ provider: 'claude', ...agent })) }
            : {})
        }))
      }
    }
    if (JSON.stringify(profile) !== JSON.stringify(legacy)) return profile
    changed = true
    return current
  })
  return changed ? { ...file, profiles } : file
}

/**
 * Un WORKFLOW nommé : la façon de travailler, rendue sélectionnable et comparable.
 *
 * Aujourd'hui la manière dont un run se déroule est éparpillée en trois endroits — les modèles et
 * efforts dans les rôles, les phases dans le régime, les consignes dans les skills du kit. On ne
 * peut donc ni dire « ceci est le workflow Rapide, celui-là Rigoureux », ni rejouer le MÊME objectif
 * sous plusieurs façons de faire pour les comparer.
 *
 * Ce profil rassemble ces réglages sous un nom. Il ne remplace rien : ce qu'il ne dit pas reste régi
 * par la configuration en vigueur — un profil est un ENSEMBLE D'ÉCARTS, pas une configuration
 * complète. C'est ce qui permet d'en écrire un en trois lignes pour tester une seule variable.
 */

export type InstructionMode =
  /** La consigne s'AJOUTE aux skills du kit, qui gardent l'autorité. Défaut : le moins risqué. */
  | 'append'
  /** La consigne REMPLACE le corps de la phase — pour comparer deux méthodes, pas deux réglages. */
  | 'replace'

export interface WorkflowInstructions {
  mode: InstructionMode
  /** Consigne appliquée à toutes les phases. */
  text?: string
  /** Consigne spécifique à une phase — prime sur `text` pour cette phase. */
  perPhase?: Partial<Record<PipelinePhase, string>>
}

export interface WorkflowProfile {
  id: string
  name: string
  description?: string
  /** Écarts de provider/modèle/effort par rôle. Un rôle absent garde sa configuration courante. */
  roles?: Partial<Record<Role, Partial<RoleBinding>>>
  /**
   * Phases imposées, en chaîne. Absent → le régime décide, comportement actuel.
   * Conservé pour tout profil écrit avant le canevas : `graphOf()` le convertit à la lecture.
   */
  phases?: PipelinePhase[]
  /**
   * Le workflow comme GRAPHE : nœuds (une phase, ses agents, son quorum) et arêtes conditionnelles, dont les
   * retours bornés. Prime sur `phases`, qui n'en exprime que le cas linéaire.
   */
  graph?: WorkflowGraph
  /** Largeurs voulues : membres de panel par phase, taille du jury, plafond de sous-tâches. */
  allocation?: {
    phaseMembers?: Partial<Record<PipelinePhase, number>>
    judgeMembers?: number
    maxGreedyNodes?: number
  }
  instructions?: WorkflowInstructions
  /**
   * Le chat a-t-il le droit d'INVOQUER ce workflow de lui-même ?
   *
   * Absent vaut `true` : un profil écrit avant ce drapeau reste invocable, sans quoi une mise à jour
   * rendrait muet tout le catalogue existant. On désactive pour retirer un workflow du choix
   * automatique sans le supprimer — l'archiver en le gardant sous la main, plutôt que de devoir le
   * réécrire pour le réessayer.
   *
   * Ne touche PAS à la sélection manuelle : un workflow désactivé reste sélectionnable à la main.
   * Deux gestes différents, deux effets différents.
   */
  enabled?: boolean
}

/** Un profil n'est invocable que s'il est autorisé ET structurellement exécutable. */
export function estInvocable(profile: WorkflowProfile): boolean {
  return profile.enabled !== false && workflowProfileIssues(profile).length === 0
}

/**
 * Le graphe effectif d'un profil : celui qu'il déclare, sinon la chaîne équivalente à ses phases.
 *
 * Un seul point de lecture pour que le reste du code n'ait jamais à savoir si le profil vient d'avant ou d'après
 * le canevas — sans quoi chaque appelant réimplémenterait la migration, et l'un d'eux l'oublierait.
 */
export function graphOf(profile: WorkflowProfile): WorkflowGraph | undefined {
  if (profile.graph?.nodes?.length) return profile.graph
  if (profile.phases?.length) return graphFromPhases(profile.phases)
  return undefined
}

export interface WorkflowProfilesFile {
  profiles: WorkflowProfile[]
  /** Profil sélectionné pour le prochain run. `null` = aucun, on garde la configuration courante. */
  activeId: string | null
  /**
   * Le catalogue d'origine a déjà été semé.
   *
   * Se fier à l'EXISTENCE du fichier ne marchait pas : une installation possédant déjà un profil
   * n'a jamais reçu les workflows livrés. Un marqueur explicite sème une fois, sans ressusciter
   * ensuite ce qui a été supprimé exprès.
   */
  seeded?: boolean
  /**
   * Les identifiants des workflows livrés DÉJÀ proposés à cette installation.
   *
   * `seeded` dit « le catalogue a été semé », pas LEQUEL : un workflow ajouté au catalogue ensuite
   * n'arrivait jamais. Absent sur un fichier semé avant ce suivi — voir `seedDefaultWorkflows`.
   */
  seededIds?: string[]
}

const EMPTY: WorkflowProfilesFile = { profiles: [], activeId: null }

function workflowProfilesPath(base = ensureAutowinAppData()): string {
  return join(base, 'workflow-profiles.json')
}

/** Un identifiant sert de clé ET de nom de sélection : on refuse tout ce qui n'est pas simple. */
function safeId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value) ? value : undefined
}

/**
 * Un graphe relu du disque est refusé S'IL NE PEUT PAS TOURNER — notamment un retour sans borne, qui ferait
 * boucler un run indéfiniment. Mieux vaut retomber sur les phases du profil que charger un piège.
 */
function normalizeGraph(value: unknown): WorkflowGraph | undefined {
  if (!isPlainObject(value)) return undefined
  const nodes = Array.isArray(value.nodes) ? value.nodes : []
  const edges = Array.isArray(value.edges) ? value.edges : []
  const candidate = salvageDevientGit({
    entry: typeof value.entry === 'string' ? value.entry : '',
    nodes,
    edges
  } as WorkflowGraph)
  return graphDefects(candidate).length === 0 ? candidate : undefined
}

/**
 * La skill `salvage` a été SUPPRIMÉE le 2026-10-29 : `/git` porte son tri, puis publie
 * et range. Un graphe enregistré avant (douze profils sur le poste de l'utilisateur) fermait ses
 * runs par un nœud `salvage` dont la consigne n'existe plus : il partirait sans instruction. On le
 * relit en nœud `git`, identifiant compris (`salvage-1` → `git-1`), pour qu'un profil livré resté
 * intact garde l'empreinte du catalogue actuel — les migrations à empreinte exacte en dépendent.
 */
export function salvageDevientGit(graph: WorkflowGraph): WorkflowGraph {
  const estSalvage = (node: unknown): boolean =>
    isPlainObject(node) && node.phase === 'salvage' && typeof node.id === 'string'
  if (!graph.nodes.some(estSalvage)) return graph
  const pris = new Set(graph.nodes.map((node) => (isPlainObject(node) ? node.id : undefined)))
  const renomme = new Map<string, string>()
  for (const node of graph.nodes) {
    if (!estSalvage(node) || !node.id.startsWith('salvage-')) continue
    const neuf = `git-${node.id.slice('salvage-'.length)}`
    if (!pris.has(neuf)) renomme.set(node.id, neuf)
  }
  const id = (ancien: string): string => renomme.get(ancien) ?? ancien
  return {
    ...graph,
    entry: id(graph.entry),
    nodes: graph.nodes.map((node) =>
      estSalvage(node) ? { ...node, id: id(node.id), phase: 'git' } : node
    ),
    edges: graph.edges.map((edge) =>
      isPlainObject(edge) && typeof edge.from === 'string' && typeof edge.to === 'string'
        ? { ...edge, from: id(edge.from), to: id(edge.to) }
        : edge
    )
  }
}

function normalizeInstructions(value: unknown): WorkflowInstructions | undefined {
  if (!isPlainObject(value)) return undefined
  const mode: InstructionMode = value.mode === 'replace' ? 'replace' : 'append'
  const text = typeof value.text === 'string' && value.text.trim() ? value.text : undefined
  const perPhaseRaw = isPlainObject(value.perPhase) ? value.perPhase : undefined
  const perPhase: Record<string, string> = {}
  for (const [phase, consigne] of Object.entries(perPhaseRaw ?? {})) {
    if (typeof consigne === 'string' && consigne.trim()) perPhase[phase] = consigne
  }
  if (!text && Object.keys(perPhase).length === 0) return undefined
  return {
    mode,
    ...(text ? { text } : {}),
    ...(Object.keys(perPhase).length
      ? { perPhase: perPhase as WorkflowInstructions['perPhase'] }
      : {})
  }
}

function normalizeRoles(value: unknown): WorkflowProfile['roles'] {
  if (!isPlainObject(value)) return undefined
  const roles: Partial<Record<Role, Partial<RoleBinding>>> = {}
  for (const role of ALL_ROLES) {
    const binding = value[role]
    if (!isPlainObject(binding)) continue
    const clean: Partial<RoleBinding> = {}
    if (typeof binding.provider === 'string' && binding.provider) clean.provider = binding.provider
    if (typeof binding.model === 'string' && binding.model) clean.model = binding.model
    if (typeof binding.reasoningEffort === 'string' && binding.reasoningEffort) {
      clean.reasoningEffort = binding.reasoningEffort as RoleBinding['reasoningEffort']
    }
    if (Object.keys(clean).length) roles[role] = clean
  }
  return Object.keys(roles).length ? roles : undefined
}

/**
 * Assainit un profil venu de l'EXTÉRIEUR (fichier importé) avec exactement la même règle que la
 * relecture du fichier local. Un second validateur divergerait du premier, et c'est par cet écart
 * qu'un profil refusé au chargement passerait à l'import.
 */
export function sanitizeImportedProfile(value: unknown): WorkflowProfile | undefined {
  return normalizeProfile(value)
}

function normalizeProfile(value: unknown): WorkflowProfile | undefined {
  if (!isPlainObject(value)) return undefined
  const id = safeId(value.id)
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  // Sans identifiant ni nom, un profil n'est ni sélectionnable ni lisible : on l'écarte plutôt que
  // d'afficher une ligne fantôme dans la liste.
  if (!id || !name) return undefined
  const phases = Array.isArray(value.phases)
    ? (value.phases.filter((phase) => typeof phase === 'string') as PipelinePhase[])
    : undefined
  const allocationRaw = isPlainObject(value.allocation) ? value.allocation : undefined
  const allocation = allocationRaw
    ? {
        ...(isPlainObject(allocationRaw.phaseMembers)
          ? { phaseMembers: allocationRaw.phaseMembers as Record<PipelinePhase, number> }
          : {}),
        ...(typeof allocationRaw.judgeMembers === 'number'
          ? { judgeMembers: allocationRaw.judgeMembers }
          : {}),
        ...(typeof allocationRaw.maxGreedyNodes === 'number'
          ? { maxGreedyNodes: allocationRaw.maxGreedyNodes }
          : {})
      }
    : undefined
  const roles = normalizeRoles(value.roles)
  const graph = normalizeGraph(value.graph)
  const instructions = normalizeInstructions(value.instructions)
  const description =
    typeof value.description === 'string' && value.description.trim()
      ? value.description.trim()
      : undefined
  return {
    id,
    name,
    ...(description ? { description } : {}),
    ...(roles ? { roles } : {}),
    ...(phases && phases.length ? { phases } : {}),
    ...(graph ? { graph } : {}),
    ...(allocation && Object.keys(allocation).length ? { allocation } : {}),
    ...(instructions ? { instructions } : {}),
    // Seul le refus s'écrit (absent = invocable) : perdu ici, l'interrupteur « le chat peut
    // l'invoquer » de la vue Workflows se rallumait à la relecture suivante.
    ...(value.enabled === false ? { enabled: false } : {})
  }
}

/**
 * Relit les profils. Un fichier absent, corrompu ou partiellement invalide ne fait JAMAIS échouer :
 * on rend ce qui est lisible. Un réglage de confort ne doit pas empêcher l'app de démarrer.
 */
function decodeWorkflowProfiles(parsed: unknown): WorkflowProfilesFile | undefined {
  if (!isPlainObject(parsed)) return undefined
  if (!Array.isArray(parsed.profiles)) return undefined
  if (parsed.activeId !== null && typeof parsed.activeId !== 'string') return undefined
  if (parsed.seeded !== undefined && typeof parsed.seeded !== 'boolean') return undefined
  const profiles: WorkflowProfile[] = []
  const seen = new Set<string>()
  for (const raw of parsed.profiles) {
    const profile = normalizeProfile(raw)
    // Deux profils de même identifiant rendraient la sélection ambiguë : le premier gagne.
    if (profile && !seen.has(profile.id)) {
      seen.add(profile.id)
      profiles.push(profile)
    }
  }
  const activeCandidate = safeId(parsed.activeId)
  // Un profil sélectionné qui n'existe plus vaut « aucun » : jamais une sélection fantôme.
  const activeId = activeCandidate && seen.has(activeCandidate) ? activeCandidate : null
  // Le marqueur de semis se RELIT : sans lui, chaque démarrage resèmerait le catalogue et
  // ressusciterait les workflows livrés que l'utilisateur a supprimés. Même chose pour la liste des
  // workflows déjà proposés : la perdre ferait revenir un workflow livré supprimé.
  if (parsed.seededIds !== undefined && !Array.isArray(parsed.seededIds)) return undefined
  const seededIds = Array.isArray(parsed.seededIds)
    ? [...new Set(parsed.seededIds.map(safeId).filter((id): id is string => Boolean(id)))]
    : undefined
  return {
    profiles,
    activeId,
    ...(parsed.seeded === true ? { seeded: true } : {}),
    ...(seededIds ? { seededIds } : {})
  }
}

export function loadWorkflowProfiles(path = workflowProfilesPath()): WorkflowProfilesFile {
  try {
    return readDurableJson(path, decodeWorkflowProfiles) ?? { ...EMPTY }
  } catch {
    // Un réglage de confort corrompu ne doit pas empêcher le démarrage. Une version valide précédente
    // a déjà été tentée par readDurableJson ; sans elle, on repart d'un catalogue vide explicite.
    return { ...EMPTY }
  }
}

/** Écrit les profils de façon atomique. Toute erreur remonte avant l'application runtime. */
export function saveWorkflowProfiles(
  file: WorkflowProfilesFile,
  path = workflowProfilesPath()
): void {
  writeDurableJson(path, file, decodeWorkflowProfiles)
}

/** Ajoute ou remplace un profil, en conservant la sélection courante quand elle reste valide. */
export function upsertWorkflowProfile(
  file: WorkflowProfilesFile,
  profile: WorkflowProfile
): WorkflowProfilesFile {
  const normalized = normalizeProfile(profile)
  if (!normalized) return file
  const profiles = file.profiles.some((candidate) => candidate.id === normalized.id)
    ? file.profiles.map((candidate) => (candidate.id === normalized.id ? normalized : candidate))
    : [...file.profiles, normalized]
  return { ...file, profiles, activeId: file.activeId }
}

/** Supprime un profil. Supprimer celui qui est SÉLECTIONNÉ remet la sélection à « aucun ». */
export function removeWorkflowProfile(
  file: WorkflowProfilesFile,
  id: string
): WorkflowProfilesFile {
  const profiles = file.profiles.filter((profile) => profile.id !== id)
  // `...file` : sans lui, supprimer un profil effaçait le marqueur de semis — et le catalogue
  // entier revenait au démarrage suivant, y compris ce qu'on venait de supprimer.
  return { ...file, profiles, activeId: file.activeId === id ? null : file.activeId }
}

/** Sélectionne un profil. Un identifiant inconnu vaut « aucun » plutôt qu'une sélection invalide. */
export function selectWorkflowProfile(
  file: WorkflowProfilesFile,
  id: string | null
): WorkflowProfilesFile {
  if (id === null) return { ...file, activeId: null }
  return { ...file, activeId: file.profiles.some((profile) => profile.id === id) ? id : null }
}

/**
 * Ce qui empêche un profil de tourner, en clair. Liste vide = jouable.
 *
 * Un profil SANS topologie n'a aucun défaut : il n'exprime que des écarts (modèles, consignes) et le
 * régime décide des phases. Le défaut visé ici est l'autre cas — une topologie DÉCLARÉE mais morte.
 */
export function workflowProfileIssues(profile: WorkflowProfile): string[] {
  const graph = graphOf(profile)
  if (!graph) return []
  if (!graph.nodes.length) return ['workflow vide : aucune phase à jouer']
  return graphDefects(graph).map((defect) => defect.message)
}

/**
 * Le profil sélectionné REFUSÉ, s'il l'est — avec de quoi le dire à l'utilisateur.
 *
 * `activeId` n'était revérifié que sur l'EXISTENCE de l'id : un workflow imposé au chat puis cassé
 * par une édition restait porté au moteur, et le prompt suivant partait sur un graphe injouable.
 */
export function activeWorkflowRefusal(
  file: WorkflowProfilesFile
): { profile: WorkflowProfile; issues: string[]; message: string } | undefined {
  const selected = file.profiles.find((profile) => profile.id === file.activeId)
  if (!selected) return undefined
  const issues = workflowProfileIssues(selected)
  if (!issues.length) return undefined
  return {
    profile: selected,
    issues,
    message: `Workflow « ${selected.name} » imposé au chat mais non exécutable : ${issues.join(' ; ')}. Il ne sera pas joué — corrige-le ou désélectionne-le.`
  }
}

/**
 * Boîte aux lettres mono-consommation du refus actif.
 *
 * L'application applique le profil persistant AVANT de créer sa fenêtre. Un simple événement live
 * est donc perdu au démarrage ; cette boîte conserve le message jusqu'au premier Chat monté.
 */
export class WorkflowRefusalMailbox {
  private pending: { id: number; text: string } | null = null
  private sequence = 0

  update(file: WorkflowProfilesFile): ReturnType<typeof activeWorkflowRefusal> {
    const refusal = activeWorkflowRefusal(file)
    this.pending = refusal ? { id: ++this.sequence, text: refusal.message } : null
    return refusal
  }

  peek(): { id: number; text: string } | null {
    return this.pending ? { ...this.pending } : null
  }

  acknowledge(id: number): boolean {
    if (this.pending?.id !== id) return false
    this.pending = null
    return true
  }
}

/**
 * Le profil sélectionné, ou `undefined` — auquel cas la configuration courante s'applique. Un profil
 * sélectionné mais INEXÉCUTABLE vaut `undefined` : mieux vaut le régime courant qu'un graphe mort.
 */
export function activeWorkflowProfile(file: WorkflowProfilesFile): WorkflowProfile | undefined {
  const selected = file.profiles.find((profile) => profile.id === file.activeId)
  if (!selected) return undefined
  return workflowProfileIssues(selected).length ? undefined : selected
}
