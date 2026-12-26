import { describe, expect, it } from 'vitest'
import type { TraceEventV1 } from './trace-event'
import { IndexDeFil, RESUME_MAX, roleDEvenement, type RoleDEvenement } from './timeline-regle'
import type { ActionDeTimeline } from '../../shared/timeline-multi-fils'

const T0 = Date.parse('2026-12-26T10:00:00Z')
let n = 0
function ev(
  type: TraceEventV1['type'],
  plus: Partial<Omit<TraceEventV1, 'payloads'>> & {
    s?: number
    contenu?: string
    nom?: string
  } = {}
): TraceEventV1 {
  const { s = 0, contenu = 'texte', nom, ...reste } = plus
  return {
    schema: 'autowin.trace/v1',
    id: `t1:x:${n++}`,
    conversationId: 'conv-1',
    turnId: 't1',
    timestamp: new Date(T0 + s * 1000).toISOString(),
    sequence: n,
    type,
    status: 'completed',
    actor: { id: 'a', kind: 'agent', label: 'Acteur' },
    channel: 'internal',
    payloads: [{ kind: 'tool-call', content: contenu, ...(nom ? { name: nom } : {}) }],
    observation: { boundary: 'test', fidelity: 'exact' },
    ...reste
  }
}
const agent = { agentId: 'build:subagent', phase: 'build', attemptId: 'essai-1' }
const juge = { agentId: 'judge:single', phase: 'judge', attemptId: 'essai-2' }

function indexer(...evenements: TraceEventV1[]): ActionDeTimeline[] {
  const index = new IndexDeFil('conv-1', 1)
  evenements.forEach((e) => index.ajouter(e))
  return index.extraire(undefined, -Infinity, Infinity)?.paquet.actions ?? []
}

describe('rôle de chaque événement de trace', () => {
  const cas: Array<[string, TraceEventV1, RoleDEvenement]> = [
    ['demande', ev('message', { id: 't1:demande-recue' }), 'demande'],
    ['message envoyé au modèle', ev('message'), 'exclu'],
    ['geste', ev('tool-call', { id: 't1:geste:1' }), 'geste'],
    ['outil Autowin', ev('tool-call', { id: 't1:action:0:command' }), 'outil'],
    ['outil d’un agent', ev('tool-call', { execution: agent }), 'outil-d-agent'],
    ['relevé de fichiers', ev('tool-call', { execution: agent, nom: 'workspace_delta' }), 'exclu'],
    ['retour d’outil', ev('tool-result'), 'retour-d-outil'],
    ['réponse', ev('model-response'), 'reponse'],
    ['réponse d’un agent', ev('model-response', { execution: agent }), 'fin-d-agent'],
    ['départ d’agent', ev('handoff', { execution: agent, status: 'running' }), 'depart-d-agent'],
    ['fin d’agent', ev('handoff', { execution: agent }), 'fin-d-agent'],
    ['verdict', ev('verdict', { execution: juge }), 'fin-d-agent'],
    ['doublon d’outil natif', ev('handoff', { contenu: 'outil natif remember' }), 'rattache'],
    ['annonce des outils', ev('handoff', { contenu: 'outils servis' }), 'exclu'],
    ['contrôle final', ev('gate', { id: 't1:run:r:closure:9' }), 'controle'],
    ['ouverture', ev('gate', { id: 't1:run:r:closure:1', status: 'running' }), 'exclu'],
    ['issue', ev('gate', { id: 't1:outcome:9' }), 'rattache'],
    ['refus', ev('gate', { contenu: 'BLOQUÉ: non' }), 'refus-d-agent'],
    ['message d’étape', ev('gate', { contenu: 'ok' }), 'exclu'],
    ['erreur', ev('error'), 'incident'],
    ['arrêt', ev('cancellation'), 'incident'],
    ['nouvel essai', ev('retry'), 'incident'],
    ['livrable', ev('artifact'), 'rattache'],
    ['décision', ev('decision'), 'exclu'],
    ['consigne injectée', ev('injection'), 'exclu'],
    ['bornes du tour', ev('boundary'), 'exclu'],
    ['affichage', ev('response-displayed'), 'exclu']
  ]
  it.each(cas)('%s', (_nom, evenement, role) => {
    expect(roleDEvenement(evenement)).toBe(role)
  })
})

describe('index d’un fil', () => {
  it('étend un geste de sa durée', () => {
    const [geste] = indexer(ev('tool-call', { s: 5, metrics: { durationMs: 2000 } }))
    expect([geste.debut, geste.fin]).toEqual([T0 + 5000, T0 + 7000])
  })

  it('réunit un outil et son retour, dans les deux ordres d’écriture', () => {
    const appel = ev('tool-call', { id: 't1:action:0:command', s: 1, nom: 'remember' })
    const retour = ev('tool-result', { parentId: appel.id, s: 4, status: 'failed' })
    for (const ordre of [
      [appel, retour],
      [retour, appel]
    ]) {
      const actions = indexer(...ordre)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ debut: T0 + 1000, fin: T0 + 4000, etat: 'echec' })
      expect(actions[0].ouverte).toBeUndefined()
      expect(actions[0].resume).toContain('remember')
    }
  })

  it('compte un retour orphelin comme une action', () => {
    expect(indexer(ev('tool-result', { parentId: 'perdu' }))).toHaveLength(1)
  })

  it('réunit départ, fin et réponse d’un agent, avec ses outils', () => {
    const actions = indexer(
      ev('handoff', { execution: agent, status: 'running', s: 0 }),
      ev('handoff', { execution: agent, id: 'fin', s: 60 }),
      ev('model-response', { execution: agent, s: 61 }),
      ev('tool-call', { execution: agent, s: 60 }),
      ev('tool-call', { execution: agent, s: 60, status: 'failed' })
    )
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({
      eventId: 'fin',
      debut: T0,
      fin: T0 + 60_000,
      outils: 2,
      outilsEnEchec: 1,
      etat: 'ok'
    })
    expect(actions[0].ouverte).toBeUndefined()
  })

  it('garde ouvert un agent sans fin', () => {
    const [a] = indexer(ev('handoff', { execution: agent, status: 'running' }))
    expect(a.ouverte).toBe(true)
  })

  it('marque refusé le juge visé par un contrôle, et dit que ses outils manquent', () => {
    const fin = ev('verdict', { execution: juge, s: 9 })
    const refus = ev('gate', { contenu: 'BLOQUÉ: manque', parentId: fin.id })
    for (const ordre of [
      [fin, refus],
      [refus, fin]
    ])
      expect(indexer(...ordre)[0]).toMatchObject({ etat: 'refus', outilsNonTraces: true })
  })

  it('abrège, et retire l’emballage de la demande', () => {
    const [d] = indexer(
      ev('message', {
        id: 't1:demande-recue',
        contenu: `UTILISATEUR: <message_utilisateur>corrige   le bouton</message_utilisateur> suite`
      })
    )
    expect(d.resume).toBe('corrige le bouton')
    expect(indexer(ev('tool-call', { contenu: 'x'.repeat(9999) }))[0].resume).toHaveLength(
      RESUME_MAX
    )
  })

  it('compte une ligne illisible sans perdre les autres', () => {
    const index = new IndexDeFil('conv-1', 1)
    index.ajouterLigne('{coupé')
    index.ajouterLigne(JSON.stringify(ev('retry')))
    const paquet = index.extraire(undefined, -Infinity, Infinity)?.paquet
    expect(paquet).toMatchObject({ illisibles: 1 })
    expect(paquet?.actions).toHaveLength(1)
  })

  it('ne rend que ce qui a changé, ce qui touche la période, et découpe sans rien perdre', () => {
    const index = new IndexDeFil('conv-1', 1)
    for (let s = 0; s < 10; s++) index.ajouter(ev('retry', { s }))
    const vus = new Set<string>()
    let connu: ReturnType<IndexDeFil['extraire']>
    let version = undefined as { generation: number; rang: number } | undefined
    while ((connu = index.extraire(version, -Infinity, Infinity, 3))) {
      connu.paquet.actions.forEach((a) => vus.add(a.cle))
      version = connu.paquet.version
    }
    expect(vus.size).toBe(10)
    expect(index.extraire(undefined, T0 + 2000, T0 + 4000)?.paquet.actions).toHaveLength(3)
    index.ajouter(ev('retry', { s: 20 }))
    const ajout = index.extraire(version, -Infinity, Infinity)?.paquet
    expect(ajout).toMatchObject({ complet: false })
    expect(ajout?.actions).toHaveLength(1)
  })
})
