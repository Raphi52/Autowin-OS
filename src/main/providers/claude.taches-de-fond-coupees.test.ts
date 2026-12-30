import { describe, expect, it } from 'vitest'
import { FluxClaude } from './claude-evenements'

/**
 * SEULE UNE COMMANDE COUPÉE PAR LA FIN DU TOUR EST REJOUÉE.
 *
 * Suite relevée dans `run-stdout/11302c72-d2cd-4a9a-ad0c-4b9e7c414fee.stdout.jsonl` (l.5865-7816) : la
 * commande de fond `br9u3w3i3` atteint sa limite de 2 h, l'agent en est averti, travaille encore 44 min
 * et supprime ses copies. Rejouée à la fin du tour, la commande a échoué sur son `cd` et modifié le
 * dossier partagé à la place.
 */
type Evenement = Record<string, unknown>

const COMMANDE = 'cd /c/Temp/copie1; node mesures.mjs'
const session_id = 'f03d5b2f-c210-42d9-b729-258ad7591dc3'
const usage = { input_tokens: 2, output_tokens: 6, cache_read_input_tokens: 0 }

const assistant = (id: string, bloc: Evenement, parent: string | null = null): Evenement => ({
  type: 'assistant',
  message: { id, model: 'claude-opus-5-6', content: [bloc], usage },
  parent_tool_use_id: parent,
  session_id
})
const debutDeReponse = (id: string, parent: string | null = null): Evenement => ({
  type: 'stream_event',
  event: { type: 'message_start', message: { id, model: 'claude-opus-5-6', content: [] } },
  parent_tool_use_id: parent,
  session_id
})
const texte = (text: string): Evenement => ({ type: 'text', text })
const outil = (id: string, command: string, enFond = false): Evenement => ({
  type: 'tool_use',
  id,
  name: 'Bash',
  input: { command, ...(enFond ? { run_in_background: true } : {}) }
})
const retour = (id: string): Evenement => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  parent_tool_use_id: null,
  session_id
})
const lancement = (tache: string, commande: string): Evenement[] => [
  debutDeReponse(`msg_${tache}`),
  assistant(`msg_${tache}`, outil(`toolu_${tache}`, commande, true)),
  {
    type: 'system',
    subtype: 'task_started',
    task_id: tache,
    tool_use_id: `toolu_${tache}`,
    description: 'Enchaîne les mesures',
    is_backgrounded: true,
    task_type: 'local_bash',
    session_id
  },
  retour(`toolu_${tache}`)
]
const coupure = (tache: string): Evenement[] => [
  {
    type: 'system',
    subtype: 'task_updated',
    task_id: tache,
    patch: { status: 'killed', end_time: 1798582352155 },
    session_id
  },
  {
    type: 'system',
    subtype: 'task_notification',
    task_id: tache,
    tool_use_id: `toolu_${tache}`,
    status: 'stopped',
    summary: 'Background command "Enchaîne les mesures" was stopped',
    session_id
  },
  { type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id }
]
const FIN: Evenement = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  num_turns: 3,
  result: 'Voilà.',
  session_id,
  total_cost_usd: 0.1,
  usage
}

function jouer(...evenements: Evenement[]): { texte: string; relancees: string[] } {
  const flux = new FluxClaude(
    {
      opts: { claude: { relancerTachesDeFond: true } },
      workflow: false,
      configDesEtapes: {},
      dossierDuTour: process.cwd()
    },
    {
      diffuser: () => {},
      tenirEnVie: () => {},
      armerFin: () => {},
      interrompre: (erreur) => {
        throw erreur
      }
    }
  )
  flux.lire(evenements.map((e) => `${JSON.stringify(e)}\n`).join(''))
  flux.terminerLecture()
  const bilan = flux.bilan(false)
  return {
    texte: bilan.text,
    relancees: (bilan.tachesDeFondARelancer ?? []).map((t) => t.commande)
  }
}

const reponseFinale = [debutDeReponse('msg_fin'), assistant('msg_fin', texte('Voilà.'))]

describe('claude — commande de fond coupée', () => {
  it('en cours de tour, puis l’agent appelle des outils : jamais rejouée, aucun avis', () => {
    const r = jouer(
      ...lancement('br9u3w3i3', COMMANDE),
      debutDeReponse('msg_attente'),
      assistant('msg_attente', outil('toolu_attente', 'sleep 60')),
      ...coupure('br9u3w3i3'),
      retour('toolu_attente'),
      debutDeReponse('msg_suite'),
      assistant('msg_suite', outil('toolu_suite', 'rm -r /c/Temp/copie1')),
      retour('toolu_suite'),
      ...reponseFinale,
      FIN
    )
    expect(r.relancees).toEqual([])
    expect(r.texte).toBe('Voilà.')
  })

  it.each([
    ['une nouvelle réponse sans outil', reponseFinale],
    ['une nouvelle réponse sans flux partiel', [assistant('msg_fin', texte('Voilà.'))]],
    [
      'un appel d’outil dans la réponse déjà commencée',
      [assistant('msg_b1', outil('toolu_2', 'ls'))]
    ]
  ])('suivie par %s : pas rejouée', (_cas, suite) => {
    const r = jouer(...lancement('b1', COMMANDE), ...coupure('b1'), ...suite, FIN)
    expect(r.relancees).toEqual([])
    expect(r.texte).not.toMatch(/Tâche de fond/)
  })

  it('un second avis d’arrêt après la reprise du travail ne la ressuscite pas', () => {
    const r = jouer(
      ...lancement('b1', COMMANDE),
      ...coupure('b1'),
      ...reponseFinale,
      ...coupure('b1'),
      FIN
    )
    expect(r).toEqual({ texte: 'Voilà.', relancees: [] })
  })

  it('coupée par la fin du tour, sans activité entre les deux : rejouée une fois', () => {
    const r = jouer(...lancement('b1', COMMANDE), ...reponseFinale, ...coupure('b1'), FIN)
    expect(r.relancees).toEqual([COMMANDE])
    expect(r.texte).toContain('Tâche de fond reprise par Autowin')
  })

  it.each([
    ['la fin de la réponse en cours', [assistant('msg_fin', texte('Voilà.'))]],
    [
      'un sous-agent, qui n’a pas reçu l’avis',
      [
        debutDeReponse('msg_sous', 'toolu_agent'),
        assistant('msg_sous', outil('toolu_sous', 'ls'), 'toolu_agent')
      ]
    ],
    [
      'un message fabriqué par le CLI',
      [
        {
          type: 'assistant',
          message: { id: 'x', model: '<synthetic>', content: [texte('API Error')] },
          session_id
        }
      ]
    ]
  ])('suivie seulement par %s : rejouée', (_cas, suite) => {
    const r = jouer(
      ...lancement('b1', COMMANDE),
      debutDeReponse('msg_fin'),
      ...coupure('b1'),
      ...suite,
      FIN
    )
    expect(r.relancees).toEqual([COMMANDE])
  })

  it('une coupée en cours de tour et une encore ouverte à la fin : seule la seconde est rejouée', () => {
    const r = jouer(
      ...lancement('b1', COMMANDE),
      ...coupure('b1'),
      ...lancement('b2', 'node suite.mjs'),
      ...reponseFinale,
      FIN
    )
    expect(r.relancees).toEqual(['node suite.mjs'])
    expect(r.texte).not.toContain(COMMANDE)
  })
})
