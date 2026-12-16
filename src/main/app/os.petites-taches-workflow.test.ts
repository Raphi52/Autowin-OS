import { describe, expect, it, vi } from 'vitest'

/**
 * LE CHOIX AUTOMATIQUE DU WORKFLOW LIT LE MODÈLE DES SOUS-AGENTS.
 *
 * `poseWorkflowDynamique` part sur le modèle des sous-agents : celui de la conversation concernée
 * (`conv.modeleSousAgents ?? conv.modeleChoisi`) s'il est connu et porte un modèle, sinon le rôle
 * global `subagent`.
 */
vi.mock('../profil/role-store', () => ({ loadRoleBindings: () => undefined, saveRoleBindings: vi.fn() }))
vi.mock('../workflow/workflow-profiles', async (original) => ({
  ...(await original<typeof import('../workflow/workflow-profiles')>()),
  loadWorkflowProfiles: () => ({ profiles: [] })
}))
// Aucun choix posé à la main : le choix automatique tourne (test du fil ci-dessous).
vi.mock('../workflow/workflow-selection', async (original) => ({
  ...(await original<typeof import('../workflow/workflow-selection')>()),
  loadWorkflowSelections: () => ({ byConversation: {} })
}))

const { AutowinOS } = await import('./os')
const { RoleModelConfig } = await import('../profil/roles')

const TACHE =
  'Ajoute un export CSV du journal des coûts avec un test qui vérifie les colonnes produites.'
const CHAT = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'xhigh' } as const
const SOUS_AGENT = {
  provider: 'claude',
  model: 'claude-sonnet-4-6',
  reasoningEffort: 'medium'
} as const

type Envoi = { text: string; provider: string; model?: string; usage?: Record<string, number> }

async function poser(
  roles: InstanceType<typeof RoleModelConfig>,
  reponses: Envoi[],
  options?: {
    conversationId?: string
    conversations?: { get: (id: string) => Record<string, unknown> | undefined }
  }
): Promise<{
  resultat: unknown
  send: ReturnType<typeof vi.fn>
  lignes: Array<Record<string, unknown>>
}> {
  const file = [...reponses]
  const send = vi.fn(async () => file.shift() ?? { text: 'WORKFLOW: aucun', provider: 'claude' })
  const lignes: Array<Record<string, unknown>> = []
  const fake = {
    roles,
    registry: { send },
    conversations: options?.conversations,
    cost: { add: (l: Record<string, unknown>) => lignes.push(l) }
  }
  const resultat = await (
    AutowinOS.prototype as unknown as {
      poseWorkflowDynamique: (task: string, conversationId?: string) => Promise<unknown>
    }
  ).poseWorkflowDynamique.call(fake, TACHE, options?.conversationId)
  return { resultat, send, lignes }
}

async function appelDuChoix(
  roles: InstanceType<typeof RoleModelConfig>,
  options?: {
    conversationId?: string
    conversations?: { get: (id: string) => Record<string, unknown> | undefined }
  }
): Promise<{ provider: string; model?: string; reasoningEffort?: string }> {
  const { send } = await poser(roles, [{ text: '{"kind":"none"}', provider: 'claude' }], options)
  expect(send).toHaveBeenCalledTimes(1)
  const [provider, , opts] = send.mock.calls[0] as unknown as [
    string,
    unknown,
    { model?: string; reasoningEffort?: string }
  ]
  return { provider, model: opts.model, reasoningEffort: opts.reasoningEffort }
}

describe('choix automatique du workflow — modèle des sous-agents', () => {
  it('part sur le modèle global subagent quand aucun fil ne porte de modèle', async () => {
    const roles = new RoleModelConfig({ orchestrator: CHAT, subagent: SOUS_AGENT })
    await expect(appelDuChoix(roles)).resolves.toEqual(SOUS_AGENT)
  })

  it('préfère modeleSousAgents du fil, sinon modeleChoisi du fil', async () => {
    const roles = new RoleModelConfig({ orchestrator: CHAT, subagent: SOUS_AGENT })
    const conversations = {
      get: (id: string) =>
        id === 'conv-sous'
          ? {
              modeleChoisi: CHAT,
              modeleSousAgents: { provider: 'codex', model: 'gpt-6-luna', reasoningEffort: 'low' }
            }
          : id === 'conv-chat'
            ? { modeleChoisi: CHAT }
            : undefined
    }
    await expect(
      appelDuChoix(roles, { conversationId: 'conv-sous', conversations })
    ).resolves.toEqual({
      provider: 'codex',
      model: 'gpt-6-luna',
      reasoningEffort: 'low'
    })
    await expect(
      appelDuChoix(roles, { conversationId: 'conv-chat', conversations })
    ).resolves.toEqual(CHAT)
  })

  // Piste 1 du scout : « nouveau » + graphe JSON est de la GÉNÉRATION, pas un choix.
  it('le choix ne demande jamais d’écrire un graphe', async () => {
    const { send } = await poser(new RoleModelConfig({ orchestrator: CHAT, subagent: SOUS_AGENT }), [])
    const [, messages] = send.mock.calls[0] as unknown as [string, Array<{ content: string }>]
    expect(messages[0].content).toContain('WORKFLOW: nouveau')
    expect(messages[0].content).not.toMatch(/Format d'un graphe/)
  })

  it('un graphe joint au choix n’est jamais exécuté : la composition repart sur le modèle du chat', async () => {
    const grapheDuChoix =
      'WORKFLOW: nouveau\n{"name":"Du choix","graph":{"entry":"b","nodes":[{"id":"b","phase":"build"}],"edges":[]}}'
    const grapheDuChat =
      'WORKFLOW: nouveau\n{"name":"Du chat","graph":{"entry":"f","nodes":[{"id":"f","phase":"frame"},{"id":"b","phase":"build"}],"edges":[{"from":"f","to":"b","when":"always"}]}}'
    const { resultat, send } = await poser(
      new RoleModelConfig({ orchestrator: CHAT, subagent: SOUS_AGENT }),
      [
        { text: grapheDuChoix, provider: 'claude', model: 'claude-sonnet-4-6' },
        { text: grapheDuChat, provider: 'claude', model: 'claude-opus-5-5' }
      ]
    )
    expect(send).toHaveBeenCalledTimes(2)
    const [, messagesDuChat, optionsDuChat] = send.mock.calls[1] as unknown as [
      string,
      Array<{ content: string }>,
      { model?: string; reasoningEffort?: string }
    ]
    expect(optionsDuChat).toEqual({ model: 'claude-opus-5-5', reasoningEffort: 'xhigh' })
    expect(messagesDuChat[0].content).toMatch(/Format d'un graphe/)
    expect((resultat as { identity?: { name?: string } }).identity?.name).toBe('Du chat')
  })

  it('chaque appel laisse une ligne de coût : modèle réel, nom de l’appel, issue', async () => {
    const { lignes } = await poser(new RoleModelConfig({ orchestrator: CHAT }), [
      {
        text: 'WORKFLOW: aucun',
        provider: 'claude',
        model: 'claude-haiku-5-5',
        usage: { inputTokens: 900, outputTokens: 4, costUsd: 0.0006 }
      }
    ])
    expect(lignes).toHaveLength(1)
    expect(lignes[0]).toMatchObject({
      role: 'petitesTaches',
      appel: 'choixWorkflow',
      model: 'claude-haiku-5-5',
      inputTokens: 900,
      outputTokens: 4,
      costUsd: 0.0006,
      issue: 'aucun'
    })
  })

  /*
   * LE COÛT DU CHOIX APPARTIENT AU FIL DU RUN (2026-11-02). Mesuré sur `cost.jsonl`
   * depuis le 20/10 : 53 lignes `choixWorkflow`, aucune avec un `conversationId`. Le test part du
   * VRAI point d'entrée du run (`poseConversationWorkflow`) : une correction qui ajouterait le fil à
   * l'appel sans le faire descendre depuis la conversation laisserait la ligne orpheline. Entrée qui
   * la ferait échouer : `conv-42`, puis le cas « nouveau » qui relance la composition.
   */
  it('les lignes du choix ET de la composition portent le fil du run', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ text: 'WORKFLOW: nouveau', provider: 'claude' })
      .mockResolvedValueOnce({ text: 'WORKFLOW: aucun', provider: 'claude' })
    const lignes: Array<Record<string, unknown>> = []
    const proto = AutowinOS.prototype as unknown as {
      poseWorkflowDynamique: unknown
      poseConversationWorkflow: (conversationId?: string, task?: string) => Promise<unknown>
    }
    const fake = {
      roles: new RoleModelConfig({ orchestrator: CHAT }),
      registry: { send },
      cost: { add: (l: Record<string, unknown>) => lignes.push(l) },
      poseWorkflowDynamique: proto.poseWorkflowDynamique
    }
    await proto.poseConversationWorkflow.call(fake, 'conv-42', TACHE)
    expect(lignes.map((l) => [l.appel, l.conversationId])).toEqual([
      ['choixWorkflow', 'conv-42'],
      ['compositionWorkflow', 'conv-42']
    ])
  })

  it('le jumeau : un run sans fil garde des lignes sans fil', async () => {
    const { lignes } = await poser(new RoleModelConfig({ orchestrator: CHAT }), [
      { text: 'WORKFLOW: aucun', provider: 'claude' }
    ])
    expect(lignes).toHaveLength(1)
    expect(lignes[0]).not.toHaveProperty('conversationId')
  })

  it('une panne du modèle n’empêche pas le run de partir, et elle est NOMMÉE', async () => {
    const avertissement = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const send = vi.fn(async () => {
      throw new Error('surcharge 529')
    })
    const fake = {
      roles: new RoleModelConfig({ orchestrator: CHAT }),
      registry: { send },
      cost: { add: vi.fn() }
    }
    await expect(
      (
        AutowinOS.prototype as unknown as {
          poseWorkflowDynamique: (task: string) => Promise<unknown>
        }
      ).poseWorkflowDynamique.call(fake, TACHE)
    ).resolves.toBeUndefined()
    expect(avertissement.mock.calls.flat().join(' ')).toContain(
      'choixWorkflow abandonné : surcharge 529'
    )
    avertissement.mockRestore()
  })
})
