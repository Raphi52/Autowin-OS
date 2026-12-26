import type { TraceEventV1 } from './trace-event'
import {
  estUnEchecDeTrace,
  type ActionDeTimeline,
  type FamilleDAction,
  type PaquetDeFil,
  type TourDeTimeline,
  type VersionDeFil
} from '../../shared/timeline-multi-fils'

/**
 * CE QUI COMPTE COMME UNE ACTION, et l'index d'un fil tenu à jour événement par événement.
 *
 * Une trace écrit plusieurs lignes pour un même geste (départ, retour, réponse, contrôle) : les compter
 * toutes gonflerait la timeline, en ignorer une la ferait mentir. Chaque type de trace a donc son
 * rôle ici ; la table est exhaustive, un type ajouté sans rôle ne passe pas le typage.
 */
export type RoleDEvenement =
  /** Compte pour une action. */
  | 'demande'
  | 'geste'
  | 'outil'
  | 'outil-d-agent'
  | 'depart-d-agent'
  | 'reponse'
  | 'controle'
  | 'incident'
  /** Complète une action déjà comptée. */
  | 'retour-d-outil'
  | 'fin-d-agent'
  | 'refus-d-agent'
  | 'rattache'
  /** N'est pas une action. */
  | 'exclu'

const texte = (e: TraceEventV1): string => e.payloads?.[0]?.content ?? ''
const parAgent = (e: TraceEventV1): boolean => Boolean(e.execution?.agentId)

function roleDeDelegation(e: TraceEventV1): RoleDEvenement {
  // « outil natif… » recopie un outil déjà écrit par l'agent ; les autres annoncent les outils servis.
  if (!parAgent(e)) return /^outil natif /.test(texte(e)) ? 'rattache' : 'exclu'
  return e.status === 'running' ? 'depart-d-agent' : 'fin-d-agent'
}

const ROLES: Record<TraceEventV1['type'], (e: TraceEventV1) => RoleDEvenement> = {
  message: (e) => (e.id.endsWith(':demande-recue') ? 'demande' : 'exclu'),
  'tool-call': (e) => {
    if (e.payloads?.[0]?.name === 'workspace_delta') return 'exclu'
    if (parAgent(e)) return 'outil-d-agent'
    return e.id.includes(':action:') ? 'outil' : 'geste'
  },
  'tool-result': () => 'retour-d-outil',
  'model-response': (e) => (parAgent(e) ? 'fin-d-agent' : 'reponse'),
  handoff: roleDeDelegation,
  verdict: roleDeDelegation,
  gate: (e) => {
    if (e.id.includes(':closure:')) return e.status === 'running' ? 'exclu' : 'controle'
    if (e.id.includes(':outcome:')) return 'rattache'
    return /^BLOQU/.test(texte(e)) ? 'refus-d-agent' : 'exclu'
  },
  error: () => 'incident',
  cancellation: () => 'incident',
  retry: () => 'incident',
  artifact: () => 'rattache',
  decision: () => 'exclu',
  injection: () => 'exclu',
  boundary: () => 'exclu',
  'response-displayed': () => 'exclu'
}

/** `undefined` : type inconnu de cette version de l'app. */
export function roleDEvenement(e: TraceEventV1): RoleDEvenement | undefined {
  return ROLES[e.type]?.(e)
}

export const RESUME_MAX = 120

function abrege(brut: string): string {
  // Couper avant de nettoyer : un contenu peut peser des mégaoctets.
  const demande = brut.indexOf('<message_utilisateur>')
  const depart = demande >= 0 && demande < 4_000 ? demande + '<message_utilisateur>'.length : 0
  const net = brut
    .slice(depart, depart + 600)
    .replace(/<\/message_utilisateur>[\s\S]*/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return net.length > RESUME_MAX ? `${net.slice(0, RESUME_MAX - 1)}…` : net
}

const resumeDOutil = (e: TraceEventV1): string =>
  abrege(
    [e.payloads?.[0]?.name ?? e.actor?.label, texte(e).slice(0, 600)].filter(Boolean).join(' · ')
  )

interface Entree {
  action: ActionDeTimeline
  rang: number
}

export class IndexDeFil {
  /** Rangée par dernière modification : une action touchée repasse en fin de carte. */
  private readonly entrees = new Map<string, Entree>()
  private readonly tours = new Map<string, TourDeTimeline>()
  /** Fin d'agent → sa clé : c'est elle que vise le contrôle qui refuse. */
  private readonly agentParEvenement = new Map<string, string>()
  private readonly refusEnAttente = new Set<string>()
  private rang = 0
  illisibles = 0

  constructor(
    readonly id: string,
    readonly generation: number
  ) {}

  get version(): VersionDeFil {
    return { generation: this.generation, rang: this.rang }
  }

  /** Une ligne illisible est comptée, jamais fatale : le reste du fil reste lisible. */
  ajouterLigne(ligne: string): void {
    if (!ligne.trim()) return
    try {
      this.ajouter(JSON.parse(ligne) as TraceEventV1)
    } catch {
      this.illisibles += 1
      this.rang += 1
    }
  }

  ajouter(e: TraceEventV1): void {
    const heure = Date.parse(e?.timestamp)
    const role = roleDEvenement(e)
    if (!Number.isFinite(heure) || typeof e.id !== 'string' || !role)
      throw new Error('événement illisible')
    this.rang += 1
    this.etendreLeTour(e.turnId, heure)
    const duree = Math.max(0, e.metrics?.durationMs ?? 0)
    const echec = estUnEchecDeTrace(e.type, e.status)
    const etat = echec ? 'echec' : 'ok'
    const cleDAgent = `agent:${e.execution?.attemptId ?? `${e.turnId}:${e.execution?.agentId}`}`

    switch (role) {
      case 'demande':
      case 'controle':
      case 'incident':
      case 'reponse':
      case 'geste': {
        const famille: FamilleDAction = role
        const fin = role === 'geste' ? heure + duree : heure
        this.poser(e.id, {
          eventId: e.id,
          tourId: e.turnId,
          famille,
          debut: heure,
          fin,
          etat,
          resume: role === 'geste' ? resumeDOutil(e) : abrege(texte(e))
        })
        this.etendreLeTour(e.turnId, fin)
        return
      }
      case 'outil': {
        const retour = this.entrees.get(e.id)?.action
        this.poser(e.id, {
          eventId: e.id,
          tourId: e.turnId,
          famille: 'outil',
          debut: Math.min(heure, retour?.debut ?? heure),
          fin: retour?.fin ?? heure,
          ...(retour ? {} : { ouverte: true as const }),
          etat: retour?.etat ?? etat,
          resume: resumeDOutil(e)
        })
        return
      }
      case 'retour-d-outil': {
        const cle = e.parentId ?? e.id
        const appel = this.entrees.get(cle)?.action
        this.poser(cle, {
          eventId: appel?.eventId ?? e.id,
          tourId: e.turnId,
          famille: 'outil',
          debut: Math.min(appel?.debut ?? heure, heure - duree),
          fin: heure,
          etat,
          resume: appel?.resume ?? resumeDOutil(e)
        })
        return
      }
      case 'depart-d-agent': {
        const connu = this.entrees.get(cleDAgent)?.action
        const fini = connu && !connu.ouverte
        this.poser(cleDAgent, {
          ...connu,
          eventId: fini ? connu.eventId : e.id,
          tourId: e.turnId,
          famille: 'agent',
          debut: heure,
          fin: fini ? connu.fin : heure,
          ...(fini ? {} : { ouverte: true as const }),
          etat: connu?.etat ?? etat,
          resume: connu?.resume || this.nomDAgent(e),
          ...this.sansOutilsDeJuge(e)
        })
        return
      }
      case 'fin-d-agent': {
        const { ouverte, ...connu } = this.entrees.get(cleDAgent)?.action ?? { ouverte: undefined }
        const dejaFini = 'debut' in connu && !ouverte
        // La réponse du modèle double la fin déléguée : elle ne sert que si celle-ci manque.
        if (dejaFini && e.type === 'model-response') return
        const refuse = this.refusEnAttente.delete(e.id)
        this.poser(cleDAgent, {
          ...connu,
          eventId: e.id,
          tourId: e.turnId,
          famille: 'agent',
          debut: 'debut' in connu ? connu.debut : heure - duree,
          fin: heure,
          etat: echec ? 'echec' : refuse ? 'refus' : 'ok',
          resume: abrege(`${this.nomDAgent(e)} · ${texte(e).slice(0, 600)}`),
          ...this.sansOutilsDeJuge(e)
        })
        this.agentParEvenement.set(e.id, cleDAgent)
        return
      }
      case 'outil-d-agent': {
        const connu = this.entrees.get(cleDAgent)?.action
        const outils = (connu?.outils ?? 0) + 1
        const outilsEnEchec = (connu?.outilsEnEchec ?? 0) + (echec ? 1 : 0)
        const { outilsNonTraces: _vus, ...base } = connu ?? {
          eventId: e.id,
          tourId: e.turnId,
          famille: 'agent' as const,
          debut: heure,
          fin: heure,
          ouverte: true as const,
          etat: 'ok' as const,
          resume: this.nomDAgent(e)
        }
        this.poser(cleDAgent, { ...base, outils, ...(outilsEnEchec ? { outilsEnEchec } : {}) })
        return
      }
      case 'refus-d-agent': {
        const cle = e.parentId ? this.agentParEvenement.get(e.parentId) : undefined
        const agent = cle ? this.entrees.get(cle)?.action : undefined
        if (cle && agent) {
          if (agent.etat === 'ok') this.poser(cle, { ...agent, etat: 'refus' })
        } else if (e.parentId) this.refusEnAttente.add(e.parentId)
        return
      }
      case 'rattache':
      case 'exclu':
        return
    }
  }

  /** Ce qui a changé depuis `connu` et touche la période, `max` actions au plus. */
  extraire(
    connu: VersionDeFil | undefined,
    debut: number,
    fin: number,
    max = Infinity
  ): { paquet: PaquetDeFil; tronque: boolean } | undefined {
    const complet = connu?.generation !== this.generation
    const depuis = complet ? -1 : connu.rang
    if (depuis === this.rang) return undefined
    const actions: ActionDeTimeline[] = []
    let atteint = this.rang
    let tronque = false
    for (const { action, rang } of this.entrees.values()) {
      if (rang <= depuis || action.debut > fin || (!action.ouverte && action.fin < debut)) continue
      if (actions.length >= max) {
        tronque = true
        break
      }
      actions.push(action)
      atteint = rang
    }
    return {
      tronque,
      paquet: {
        id: this.id,
        version: { generation: this.generation, rang: tronque ? atteint : this.rang },
        complet,
        actions,
        tours: [...this.tours.values()].filter((t) => t.fin >= debut && t.debut <= fin),
        illisibles: this.illisibles
      }
    }
  }

  private nomDAgent(e: TraceEventV1): string {
    const { phase, agentId } = e.execution ?? {}
    const variante = agentId?.split(':')[1]
    return [phase ?? agentId ?? e.actor?.label, variante]
      .filter((mot) => mot && mot !== 'subagent' && mot !== 'single')
      .join(' ')
  }

  private sansOutilsDeJuge(e: TraceEventV1): { outilsNonTraces?: true } {
    return e.type === 'verdict' ? { outilsNonTraces: true } : {}
  }

  private etendreLeTour(id: string, heure: number): void {
    const tour = this.tours.get(id)
    if (!tour) this.tours.set(id, { id, debut: heure, fin: heure })
    else {
      tour.debut = Math.min(tour.debut, heure)
      tour.fin = Math.max(tour.fin, heure)
    }
  }

  private poser(cle: string, action: Omit<ActionDeTimeline, 'cle'>): void {
    this.entrees.delete(cle)
    this.entrees.set(cle, { action: { ...action, cle }, rang: this.rang })
  }
}
