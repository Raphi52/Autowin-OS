/**
 * UN AGENT CRÉE UN WORKFLOW, et il reste au catalogue.
 *
 * Le moteur savait déjà composer un graphe à la volée (`workflow-dynamic.ts`) : il servait UN run,
 * sans consigne par étape, puis disparaissait. Ici l'agent, pendant son balayage `grow`, écrit un
 * workflow complet dans le fichier que lisent la vue Workflows et le choix automatique.
 *
 * Aucune règle de validité n'est réécrite : graphe jouable, retours bornés, pas de `terrain`, pire
 * cas plafonné viennent de `acceptProposedGraph`, la même porte que pour un graphe composé à la volée.
 */
import { dossiersDeSkills } from '../skills/skill-pipeline'
import { acceptProposedGraph } from './workflow-dynamic'
import { worstCaseNodeExecutions, type WorkflowGraph } from './workflow-graph'
import {
  graphOf,
  loadWorkflowProfiles,
  saveWorkflowProfiles,
  upsertWorkflowProfile,
  type WorkflowProfile
} from './workflow-profiles'
import { isRecord } from '../../shared/is-record'
import { isPipelinePhase } from '../../shared/pipeline-phases'

/** Le choix automatique ne lit que le nom, la description et l'enchaînement : trop courte, elle ne dit pas QUAND s'en servir. */
const DESCRIPTION_MIN = 30

export interface WorkflowResume {
  id: string
  nom: string
  description: string
  etapes: string
  desactive?: true
}

export interface WorkflowCree {
  id: string
  nom: string
  etapes: string
  /** Nombre maximal d'étapes jouées, retours compris : ce que le workflow peut coûter au pire. */
  pireCas: number
}

const etapesDe = (profil: WorkflowProfile): string =>
  graphOf(profil)
    ?.nodes.map((n) => n.phase)
    .join(' → ') ?? 'étapes choisies selon la demande'

export function catalogueDesWorkflows(): WorkflowResume[] {
  return loadWorkflowProfiles().profiles.map((p) => ({
    id: p.id,
    nom: p.name,
    description: p.description ?? '',
    etapes: etapesDe(p),
    ...(p.enabled === false ? { desactive: true as const } : {})
  }))
}

export function creerWorkflow(demande: Record<string, unknown>): WorkflowCree {
  const nom = texte(demande.nom)
  if (!nom) throw new Error('nom manquant : un nom court que l’utilisateur reconnaîtra')
  const description = texte(demande.description)
  if (description.length < DESCRIPTION_MIN) {
    throw new Error(
      `description trop courte (${DESCRIPTION_MIN} caractères au moins) : dis POUR QUELLES demandes ce workflow convient, c’est elle que lit le choix automatique`
    )
  }
  const graphe = objet(demande.graphe) as WorkflowGraph | undefined
  if (!graphe || !Array.isArray(graphe.nodes) || !Array.isArray(graphe.edges)) {
    throw new Error('graphe manquant ou illisible : { "entry", "nodes": [...], "edges": [...] }')
  }
  const skills = new Set(dossiersDeSkills())
  const inconnues = graphe.nodes
    .map((n) => String(n?.phase))
    .filter((p) => !isPipelinePhase(p) && !skills.has(p))
  if (inconnues.length) {
    throw new Error(
      `étape inconnue : ${inconnues.join(', ')}. Une étape est une phase (scout, frame, build, clean, judge, remake) ou le nom d’une skill du kit`
    )
  }
  const verdict = acceptProposedGraph(graphe)
  if (!verdict.ok) throw new Error(verdict.reason)
  const perPhase = consignesParEtape(demande.consignes, graphe)

  const fichier = loadWorkflowProfiles()
  const profil: WorkflowProfile = {
    id: identifiantLibre(nom, fichier.profiles),
    name: nom,
    description,
    graph: graphe,
    ...(perPhase ? { instructions: { mode: 'append', perPhase } } : {})
  }
  // Grow passe à chaque demande : sans ce refus, le catalogue se remplirait de jumeaux, et le choix
  // automatique devrait trancher entre des workflows identiques.
  const jumeau = fichier.profiles.find(
    (p) => cleDuNom(p.name) === cleDuNom(nom) || empreinte(p) === empreinte(profil)
  )
  if (jumeau) {
    throw new Error(
      `ce workflow existe déjà : « ${jumeau.name} » (${jumeau.id}) — ${etapesDe(jumeau)}. Sers-t’en, ou change l’enchaînement ou les consignes`
    )
  }
  saveWorkflowProfiles(upsertWorkflowProfile(fichier, profil))
  return {
    id: profil.id,
    nom,
    etapes: etapesDe(profil),
    pireCas: worstCaseNodeExecutions(graphe)
  }
}

const texte = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** Une commande écrite en texte porte parfois son objet en chaîne JSON. */
function objet(v: unknown): Record<string, unknown> | undefined {
  if (typeof v !== 'string') return isRecord(v) ? v : undefined
  try {
    const lu: unknown = JSON.parse(v)
    return isRecord(lu) ? lu : undefined
  } catch {
    return undefined
  }
}

type ConsignesParEtape = NonNullable<NonNullable<WorkflowProfile['instructions']>['perPhase']>

function consignesParEtape(brut: unknown, graphe: WorkflowGraph): ConsignesParEtape | undefined {
  if (brut === undefined || brut === null || brut === '') return undefined
  const lues = objet(brut)
  if (!lues) throw new Error('consignes illisibles : { "<étape>": "<consigne>" }')
  const etapes = new Set(graphe.nodes.map((n) => n.phase))
  const retenues: Record<string, string> = {}
  for (const [etape, consigne] of Object.entries(lues)) {
    // Une consigne pour une étape absente ne serait jamais lue : elle se perdrait en silence.
    if (!etapes.has(etape)) throw new Error(`consigne pour « ${etape} », absente du graphe`)
    if (texte(consigne)) retenues[etape] = texte(consigne)
  }
  return Object.keys(retenues).length ? (retenues as ConsignesParEtape) : undefined
}

const cleDuNom = (nom: string): string =>
  nom
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

function identifiantLibre(nom: string, profils: WorkflowProfile[]): string {
  const base = cleDuNom(nom).slice(0, 48) || 'workflow'
  const pris = new Set(profils.map((p) => p.id))
  let id = base
  for (let rang = 2; pris.has(id); rang += 1) id = `${base}-${rang}`
  return id
}

/** Ce que le workflow FAIT, indépendamment des identifiants donnés aux nœuds. */
function empreinte(profil: WorkflowProfile): string {
  const graphe = graphOf(profil)
  const rang = new Map(graphe?.nodes.map((n, i) => [n.id, i]))
  const trie = (o: Record<string, unknown> | undefined): unknown[] =>
    Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify({
    entree: graphe && rang.get(graphe.entry),
    noeuds: graphe?.nodes.map((n) => [
      n.phase,
      n.quorum ?? null,
      (n.agents ?? []).map((a) => trie(a as Record<string, unknown>))
    ]),
    liens: graphe?.edges
      .map((e) => [rang.get(e.from), rang.get(e.to), e.when, e.maxTraversals ?? null].join('|'))
      .sort(),
    consignes: [profil.instructions?.text ?? '', trie(profil.instructions?.perPhase)],
    roles: trie(profil.roles)
  })
}
