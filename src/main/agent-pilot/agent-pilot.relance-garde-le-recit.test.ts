import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentPilot, type PilotEvent } from './agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import type { PromptSnapshot } from '../commands/commands'
import type { ChatArtifact } from '../../shared/artifacts'
import {
  reduceAssistantPilotEvent,
  type AssistantPilotEvent,
  type HydratedAssistantMessage
} from '../../renderer/src/components/chat-view-model'

/**
 * UNE RELANCE NE REFAIT QUE LA CONCLUSION : LE RÉCIT DU TRAVAIL RESTE (2026-10-31).
 *
 * Tour réel 79a873fa : un seul appel de 3 h, son texte entrecoupé de 30 captures. Il finissait sur
 * « je reviens avec le film » ; la relance « tu promets un compte-rendu » a effacé le flux ENTIER
 * (8 384 caractères), alors que le modèle n'a réécrit que sa conclusion. L'utilisateur a perdu le
 * récit de 3 h de travail. Ici : un récit, une capture (un geste au milieu de l'appel), puis la
 * promesse. Seule la promesse doit partir.
 *
 * L'oracle est le VRAI réducteur du fil en direct (`reduceAssistantPilotEvent`), nourri des
 * événements du pilote : ce que l'utilisateur lit pendant le tour.
 */
let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'relance-recit-'))
  configureAutowinAppDataBase(racine)
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  if (racine) rmSync(racine, { recursive: true, force: true })
})

const snapshotForPrompt = async (): Promise<PromptSnapshot> => ({
  tab: 'chat',
  providers: [],
  runsBlocked: [],
  conversationsCount: 0
})

const capture: ChatArtifact = {
  id: 'capture-1',
  name: 'vol.png',
  mimeType: 'image/png',
  kind: 'image',
  size: 1,
  createdAt: 1,
  source: { provider: 'claude', tool: 'Read' }
}

type Morceau = { delta: string } | { delta: ''; artifacts: ChatArtifact[] }

function messageDuFil(events: PilotEvent[]): HydratedAssistantMessage {
  let message: HydratedAssistantMessage = {
    role: 'assistant',
    content: '',
    parts: [],
    done: false,
    turnId: 'tour-test'
  } as unknown as HydratedAssistantMessage
  for (const e of events)
    message = reduceAssistantPilotEvent(message, e as unknown as AssistantPilotEvent)
  return message
}

async function jouer(demande: string, appels: Morceau[][]) {
  const consignes: string[] = []
  const send = vi.fn(
    async (
      _provider: string,
      messages: { content: string }[],
      _options: unknown,
      onChunk?: (chunk: Morceau) => void
    ) => {
      consignes.push(messages.map((m) => m.content).join('\n'))
      const morceaux = appels.shift() ?? []
      for (const morceau of morceaux) onChunk?.(morceau)
      return { text: morceaux.map((m) => m.delta).join(''), provider: 'claude' }
    }
  )
  const registry = {
    send,
    describePrompt: () => ({
      provider: 'claude',
      transport: 'fixture',
      messages: [],
      options: {},
      limitation: 'test'
    })
  }
  const roles = {
    getBinding: () => ({ provider: 'claude', model: 'claude-test', reasoningEffort: 'low' })
  }
  const bus = {
    catalog: () => [
      { name: 'get_state', args: {}, description: 'etat' },
      { name: 'restart_app', args: {}, description: 'redémarrage' },
      { name: 'verify', args: {}, description: 'tests' },
      { name: 'remember', args: {}, description: 'mémoire' }
    ],
    snapshotForPrompt,
    exec: vi.fn(async (nom: string) => {
      if (nom === 'verify')
        return { ok: true, data: { ok: false, allowed: false, reason: 'la cible n’existe pas' } }
      if (nom === 'remember')
        return { ok: true, data: { stored: false, detail: 'portée manquante' } }
      return { ok: true, data: { tab: 'chat' } }
    })
  }
  const events: PilotEvent[] = []
  await new AgentPilot(registry as never, roles as never, bus as never).chat(
    [{ role: 'user', content: demande }],
    (event) => events.push(event),
    undefined,
    6,
    'conv-relance-recit',
    undefined, // signal
    undefined, // drainDirectives
    undefined, // bindingOverride
    undefined, // turnId
    undefined, // runtimeBinding
    undefined, // recoveredProviderCall
    undefined, // onProviderJournal
    undefined, // sendLimits
    undefined, // routingUserMessageOverride
    undefined, // tourCoupePourCeMessage
    true // exigerExperienceSoignee : la politique que la surface de chat active en vrai
  )
  const message = messageDuFil(events)
  const fil = message.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join('\n')
  return { fil, consignes, message }
}

const CLOTURE =
  '\n\n✅ Fait\n1. Rendu le film.\n\n📍 Maintenant : film rendu.\n⏳ Reste à faire : aucune étape.\n👉 Recommandé : aucune suite.'

describe('relance de forme sur un appel qui a travaillé — seule la conclusion est refaite', () => {
  it('après un verify refusé, un seul bilan actif et le premier consultable (conv-2601)', async () => {
    const { fil, message, consignes } = await jouer('vérifie la correction', [
      [
        {
          delta:
            'Je vérifie.<cmd>{"name":"verify","args":{"cible":"src/main/git/git-apres-fil.reprise.test.ts"}}</cmd>'
        }
      ],
      [
        { delta: 'Je contrôle le démarrage.' },
        { delta: '', artifacts: [capture] },
        { delta: CLOTURE.replace('film rendu', '333 tests') }
      ],
      [
        {
          delta:
            'La vérification a échoué dans ce dossier. Je reprends.<cmd>{"name":"get_state","args":{}}</cmd>'
        }
      ],
      [
        {
          delta: CLOTURE.replace(
            'film rendu',
            'La première vérification a échoué. 143 tests après reprise'
          )
        }
      ]
    ])
    expect(consignes[2]).toContain('une action de ce tour a ÉCHOUÉ')
    expect(fil).toContain('Je contrôle le démarrage.')
    expect(fil).toContain('143 tests après reprise')
    expect(fil.match(/✅ Fait/g)).toHaveLength(1)
    expect(fil).not.toContain('333 tests')
    expect(message.reponsesRemplacees?.[0].parts[0].text).toContain('333 tests')
    expect(message.parts).toContainEqual(expect.objectContaining({ name: 'verify', ok: false }))
  })

  it('l’outil annoncé absent est utilisé à la reprise et seul son dernier bilan reste ouvert', async () => {
    const { fil, message, consignes } = await jouer('vérifie le redémarrage', [
      [
        {
          delta: CLOTURE.replace(
            'film rendu',
            'La connexion locale à `restart_app` est indisponible'
          )
        }
      ],
      [{ delta: '<cmd>{"name":"restart_app","args":{"consigne":"vérifier"}}</cmd>' }],
      [{ delta: CLOTURE.replace('film rendu', 'Redémarrage programmé') }]
    ])
    expect(consignes[1]).toContain('tu affirmes ne pas disposer de')
    expect(fil.match(/✅ Fait/g)).toHaveLength(1)
    expect(fil).toContain('Redémarrage programmé')
    expect(message.reponsesRemplacees?.[0].parts[0].text).toContain('indisponible')
  })

  it('un constat sans bilan reste visible quand le modèle reprend la tâche', async () => {
    const { fil } = await jouer('vérifie la correction', [
      [{ delta: 'Je vérifie.<cmd>{"name":"verify","args":{}}</cmd>' }],
      [{ delta: 'La vérification a échoué dans ce dossier.' }],
      [{ delta: CLOTURE.replace('film rendu', 'Le test a échoué puis réussi') }]
    ])
    expect(fil).toContain('La vérification a échoué dans ce dossier.')
    expect(fil.match(/✅ Fait/g)).toHaveLength(1)
  })

  it('le bilan refait après un dépôt mémoire refusé remplace le premier', async () => {
    const { fil, message, consignes } = await jouer('retiens le résultat', [
      [{ delta: `${CLOTURE}<cmd>{"name":"remember","args":{"type":"lesson"}}</cmd>` }],
      [{ delta: `Le dépôt a échoué.${CLOTURE}` }]
    ])
    expect(fil.match(/✅ Fait/g)).toHaveLength(1)
    expect(fil).toContain('Le dépôt a échoué.')
    expect(consignes).toHaveLength(2)
    expect(consignes[1]).toContain('portée manquante')
    expect(message.reponsesRemplacees).toHaveLength(1)
  })

  it('preuve promise : le récit écrit avant la capture reste, seule la promesse part', async () => {
    const { fil, consignes } = await jouer('rends le film', [
      [{ delta: 'Je lance le rendu.<cmd>{"name":"get_state","args":{}}</cmd>' }],
      [
        { delta: 'RECIT-DU-TRAVAIL : les lettres sortent du cercle.' },
        { delta: '', artifacts: [capture] },
        { delta: '\n\nLe rendu tourne, je te tiens au courant dès qu’il a fini.' }
      ],
      [{ delta: `Le rendu est terminé.${CLOTURE}` }]
    ])
    expect(consignes.at(-1)).toContain('PROMET un compte-rendu ultérieur')
    expect(fil).toContain('RECIT-DU-TRAVAIL')
    expect(fil).not.toContain('je te tiens au courant')
    expect(fil).toContain('Le rendu est terminé.')
  })

  it('appel SANS geste : toute la réponse est remplacée, comme avant (D2, conv-267)', async () => {
    const { fil } = await jouer('rends le film', [
      [{ delta: 'Je lance le rendu.<cmd>{"name":"get_state","args":{}}</cmd>' }],
      [{ delta: 'Le rendu tourne, je te tiens au courant dès qu’il a fini.' }],
      [{ delta: `Le rendu est terminé.${CLOTURE}` }]
    ])
    expect(fil).not.toContain('je te tiens au courant')
    expect(fil).toContain('Le rendu est terminé.')
    expect(fil).toContain('Je lance le rendu.')
  })
})
