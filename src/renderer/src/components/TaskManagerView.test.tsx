// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskManagerView } from './TaskManagerView'
import { MODELE_PROMPT_TACHE } from '../../../shared/modele-prompt-tache'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = []

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.container.remove()
  }
})

function api() {
  return {
    taskManagerSnapshot: vi.fn().mockResolvedValue({
      schemaVersion: 1,
      tasks: [
        {
          id: 'task-1',
          title: 'Rapport du matin',
          prompt: 'Prépare le rapport.',
          enabled: true,
          mode: 'windows',
          destination: { kind: 'existing', conversationId: 'conv-1' },
          schedule: {
            startDate: '2026-08-03',
            time: '09:30',
            timeZone: 'Europe/Paris',
            recurrence: { unit: 'day', interval: 1 }
          },
          nextRunAt: Date.parse('2026-08-03T07:30:00.000Z'),
          createdAt: 1,
          updatedAt: 1
        }
      ],
      occurrences: [
        {
          id: 'task-1@1',
          taskId: 'task-1',
          scheduledFor: 1,
          status: 'missed',
          mode: 'active-only',
          claimedAt: 1,
          finishedAt: 1,
          error: 'Autowin était arrêté.'
        },
        {
          id: 'task-1@0',
          taskId: 'task-1',
          scheduledFor: 0,
          status: 'completed',
          mode: 'legacy-unknown',
          claimedAt: 0,
          finishedAt: 0
        }
      ],
      alerts: [
        {
          id: 'alert-1',
          taskId: 'task-1',
          occurrenceId: 'task-1@1',
          kind: 'missed',
          message: 'Autowin était arrêté.',
          createdAt: 1
        }
      ],
      scheduler: {
        running: true,
        nextWakeAt: Date.parse('2026-08-03T07:30:00.000Z'),
        relayAvailable: true
      }
    }),
    conversations: vi
      .fn()
      .mockResolvedValue([
        { id: 'conv-1', title: 'Projet CONTOSO', category: 'codex', provider: 'codex' }
      ]),
    models: vi.fn().mockResolvedValue([
      {
        id: 'ollama:qwen',
        provider: 'ollama',
        model: 'qwen',
        reasoningEfforts: ['none'],
        defaultReasoningEffort: 'none'
      },
      {
        id: 'claude:sonnet',
        provider: 'claude',
        model: 'claude-sonnet',
        reasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'medium'
      }
    ]),
    providerStatus: vi.fn().mockResolvedValue([
      { provider: 'kimi', status: 'authenticated', testable: true },
      { provider: 'ollama', status: 'authenticated', testable: true }
    ]),
    roles: vi.fn().mockResolvedValue({
      orchestrator: { provider: 'codex', model: 'gpt-5.4' }
    }),
    taskManagerCreate: vi.fn().mockResolvedValue({ id: 'task-2' }),
    taskManagerUpdate: vi.fn().mockResolvedValue({ id: 'task-1' }),
    taskManagerRemove: vi.fn().mockResolvedValue(true),
    taskManagerAcknowledge: vi.fn().mockResolvedValue(true),
    taskManagerRunNow: vi.fn().mockResolvedValue({ started: true }),
    taskManagerSetSender: vi.fn().mockResolvedValue({ id: 'task-1' }),
    taskManagerTeamsConnect: vi.fn().mockResolvedValue({
      ok: true,
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://microsoft.com/devicelogin',
      expiresAt: 0
    }),
    onAppEvent: vi.fn(
      (_listener: (event: { type: string; scope?: string }) => void) => () => undefined
    )
  }
}

async function mount(
  mockApi = api(),
  props: {
    onOpenConversation?: (target: { conversationId: string; turnId?: string }) => void
    section?: 'watchdog' | 'planification'
  } = {}
) {
  Object.defineProperty(window, 'api', { configurable: true, value: mockApi })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  await act(async () => root.render(createElement(TaskManagerView, { active: true, ...props })))
  return { container, mockApi, root }
}

describe('TaskManagerView', () => {
  it('ne double pas le chargement initial sous StrictMode', async () => {
    const mockApi = api()
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mounted.push({ root, container })

    await act(async () => {
      root.render(createElement(StrictMode, null, createElement(TaskManagerView, { active: true })))
    })

    expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(1)
    expect(mockApi.conversations).toHaveBeenCalledTimes(1)
    expect(mockApi.models).toHaveBeenCalledTimes(1)
  })

  it('rend les tâches, la garantie Windows et les alertes manquées', async () => {
    const { container } = await mount()

    expect(container.textContent).toContain('Rapport du matin')
    expect(container.textContent).toContain('Autonome Windows')
    expect(container.textContent).toContain('Autowin était arrêté.')
    expect(container.querySelector('[data-testid="task-manager-view"]')).not.toBeNull()
  })

  it('désactive la suppression tant qu’une occurrence est active', async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.occurrences[0].status = 'running'
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)

    const { container } = await mount(mockApi)
    const remove = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Supprimer'
    )

    expect(remove?.disabled).toBe(true)
    expect(remove?.title).toMatch(/en cours/i)
  })

  it('rend visibles le coût récent et une panne de surveillance', async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.tasks[0].schedule = undefined
    snapshot.tasks[0].watchdog = {
      source: { kind: 'file-match', path: 'C:/logs/app.log', pattern: 'ERROR' },
      guards: { dedupWindowMs: 60_000, maxTriggersPerHour: 12, maxChainDepth: 0, maxPerRoot: 20 }
    }
    snapshot.watchdogs = {
      'task-1': {
        admittedLastHour: 3,
        knownCostUsdLastHour: 0.42,
        totalTokensLastHour: 12_345,
        unpricedCallsLastHour: 1,
        complaint: 'Fichier surveillé illisible'
      }
    }
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)

    // Une règle de réveil se consulte dans SON onglet : Watchdog.
    const { container } = await mount(mockApi, { section: 'watchdog' })

    expect(container.textContent).toContain('3 réveils sur la dernière heure')
    expect(container.textContent).toContain('0,42 $ connus')
    expect(container.textContent).toContain('12 345 tokens')
    expect(container.textContent).toContain('1 appel non chiffré')
    expect(container.textContent).toContain('Fichier surveillé illisible')
  })

  it("explique pourquoi un mail n'a rien déclenché, et montre une lecture en panne", async () => {
    // Avant : les motifs d'abandon restaient dans la mémoire du moteur, jamais affichés, et une
    // lecture Outlook en échec ne laissait aucune trace. « Rien ne s'est passé » n'avait pas de réponse.
    // fix-ok: mesuré le 2026-09-26 — TaskManagerView.tsx remis à HEAD (sans mailLog/mailReadError affichés) : ce test rouge (1 échec / 29, texte « Bob — Promo : ignoré, interlocuteur coupé » absent), 28 autres verts ; version corrigée restaurée (même diff) : 29/29.
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.tasks[0].schedule = undefined
    snapshot.tasks[0].watchdog = {
      source: { kind: 'outlook-mail', channel: 'outlook' },
      guards: { dedupWindowMs: 60_000, maxTriggersPerHour: 240, maxChainDepth: 0, maxPerRoot: 1 }
    }
    const at = Date.UTC(2026, 8, 26, 7, 5)
    snapshot.watchdogs = {
      'task-1': {
        admittedLastHour: 1,
        mailLog: [
          { at, channel: 'outlook', outcome: 'sender-off', from: 'Bob', subject: 'Promo' },
          { at, channel: 'outlook', outcome: 'fired', from: 'Alice', subject: 'Devis' },
          { at, channel: 'outlook', outcome: 'dedup', from: 'Alice', subject: 'Devis' },
          {
            at,
            channel: 'outlook',
            outcome: 'baseline',
            detail: '2 non lu(s) déjà là au premier démarrage'
          }
        ],
        mailReadError: { channel: 'outlook', since: at, erreur: "Outlook n'est pas ouvert" }
      }
    }
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)

    const { container } = await mount(mockApi, { section: 'watchdog' })
    const text = container.textContent ?? ''

    expect(text).toContain('Bob — Promo : ignoré, interlocuteur coupé')
    expect(text).toContain('Alice — Devis : agent lancé')
    expect(text).toContain('Alice — Devis : ignoré, déjà traité')
    expect(text).toContain('ignoré, 2 non lu(s) déjà là au premier démarrage')
    expect(text).toContain('Lecture Outlook impossible depuis')
    expect(text).toContain("Outlook n'est pas ouvert")
  })

  // Pistes n°9 et n°12 du repérage du 2026-09-26 : couper une personne se faisait seulement par
  // Modifier → Enregistrer, et aucun test d'écran ne décochait une personne.
  it('coupe une personne depuis le détail de la règle : seule elle est envoyée, avec enabled false', async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.tasks[0].schedule = undefined
    snapshot.tasks[0].watchdog = {
      source: {
        kind: 'outlook-mail',
        channel: 'outlook',
        senders: {
          'bob@x.fr': { name: 'Bob', enabled: true },
          'alice@x.fr': { name: 'Alice', enabled: false }
        }
      },
      guards: { dedupWindowMs: 60_000, maxTriggersPerHour: 240, maxChainDepth: 0, maxPerRoot: 1 }
    }
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)

    const { container } = await mount(mockApi, { section: 'watchdog' })
    const toggle = (name: string): HTMLInputElement => {
      const label = [...container.querySelectorAll('[data-testid="watchdog-detail-sender"]')].find(
        (item) => item.textContent?.includes(name)
      )
      if (!label) throw new Error(`interrupteur de ${name} absent du détail`)
      return label.querySelector('input')!
    }

    expect(toggle('Bob').checked).toBe(true)
    expect(toggle('Alice').checked).toBe(false)
    await act(async () => toggle('Bob').click())

    expect(mockApi.taskManagerSetSender).toHaveBeenCalledWith('task-1', 'bob@x.fr', false)
    expect(mockApi.taskManagerUpdate).not.toHaveBeenCalled()
  })

  // Piste n°2 : le code de connexion Teams n'allait que dans le journal de l'app.
  it('règle Teams non connectée : « Connecter Teams » demande le code, puis le code s’affiche', async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.tasks[0].schedule = undefined
    snapshot.tasks[0].watchdog = {
      source: { kind: 'outlook-mail', channel: 'teams' },
      guards: { dedupWindowMs: 60_000, maxTriggersPerHour: 240, maxChainDepth: 0, maxPerRoot: 1 }
    }
    snapshot.watchdogs = {
      'task-1': {
        admittedLastHour: 0,
        teamsSignIn: {
          state: 'disconnected',
          erreur: 'connexion Teams expirée : code non saisi à temps'
        }
      }
    }
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)

    const { container } = await mount(mockApi, { section: 'watchdog' })
    expect(container.textContent).toContain('connexion Teams expirée')
    const button = [...container.querySelectorAll('button')].find(
      (item) => item.textContent === 'Connecter Teams'
    )
    if (!button) throw new Error('bouton « Connecter Teams » absent du détail')

    mockApi.taskManagerSnapshot.mockResolvedValue({
      ...snapshot,
      watchdogs: {
        'task-1': {
          admittedLastHour: 0,
          teamsSignIn: {
            state: 'code',
            userCode: 'ABCD-EFGH',
            verificationUri: 'https://microsoft.com/devicelogin',
            expiresAt: Date.UTC(2026, 8, 26, 9, 15)
          }
        }
      }
    })
    await act(async () => button.click())

    expect(mockApi.taskManagerTeamsConnect).toHaveBeenCalledTimes(1)
    const text = container.textContent ?? ''
    expect(text).toContain('ABCD-EFGH')
    expect(text).toContain('https://microsoft.com/devicelogin')
    expect(
      [...container.querySelectorAll('button')].some(
        (item) => item.textContent === 'Connecter Teams'
      )
    ).toBe(false)
  })

  it("affiche le mode figé sur chaque ligne d'historique", async () => {
    const { container } = await mount()
    const occurrence = container.querySelector('.task-manager-occurrence')

    expect(occurrence?.textContent).toContain('Autowin actif uniquement')
  })

  it("n'invente pas la garantie d'une ancienne occurrence sans mode archivé", async () => {
    const { container } = await mount()
    const history = [...container.querySelectorAll('.task-manager-occurrence')]

    expect(history.some((occurrence) => occurrence.textContent?.includes('Mode non archivé'))).toBe(
      true
    )
  })

  // 2026-10-16 : le champ vide montre le modèle de prompt, bloc par bloc, lisible en entier.
  it('montre le modèle de prompt en exemple grisé du champ prompt', async () => {
    const { container } = await mount()
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const prompt = container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!
    expect(prompt.value).toBe('')
    expect(prompt.placeholder).toBe(MODELE_PROMPT_TACHE)
    expect(prompt.placeholder).toContain('Fait =')
    // happy-dom rend `rows` en texte : on lit l'attribut posé par le composant.
    expect(Number(prompt.getAttribute('rows'))).toBeGreaterThanOrEqual(
      MODELE_PROMPT_TACHE.split('\n').length
    )
  })

  // 2026-10-16 : partir du modèle pour l'éditer, sans jamais écraser un prompt déjà tapé.
  it('« Partir du modèle » remplit le champ vide, puis se grise tant qu’il contient un prompt', async () => {
    const { container } = await mount()
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const prompt = () => container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!
    const modele = () =>
      [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Partir du modèle'
      )!
    // Le libellé vise toujours le champ, pas le bouton posé à côté.
    expect(container.querySelector('label[for="task-manager-prompt"]')?.textContent).toBe(
      'Prompt envoyé'
    )
    expect(prompt().id).toBe('task-manager-prompt')
    expect(modele().disabled).toBe(false)

    await act(async () => modele().click())
    expect(prompt().value).toBe(MODELE_PROMPT_TACHE)
    expect(modele().disabled).toBe(true)

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        prompt(),
        'Mon prompt à moi'
      )
      prompt().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(prompt().value).toBe('Mon prompt à moi')
    expect(modele().disabled).toBe(true)
    // Un clic sur le bouton grisé ne remplace pas le prompt existant.
    await act(async () => modele().click())
    expect(prompt().value).toBe('Mon prompt à moi')
  })

  it('permet de choisir le modèle pour une conversation existante', async () => {
    const { container } = await mount()
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const model = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')

    expect(model).not.toBeNull()
    expect([...model!.options].map((option) => option.value)).toEqual([
      'agent-studio-default',
      'claude:sonnet',
      'ollama:qwen'
    ])
  })

  it('ne propose qu’une entrée quand un alias et sa version exacte ont le même libellé', async () => {
    const mockApi = api()
    mockApi.models.mockResolvedValue([
      {
        id: 'claude:opus',
        provider: 'claude',
        model: 'opus',
        label: 'Claude Opus 5 · CLI'
      },
      {
        id: 'claude:opus-5',
        provider: 'claude',
        model: 'claude-opus-5',
        label: 'Claude Opus 5 · CLI'
      },
      {
        id: 'claude:opus-4-8',
        provider: 'claude',
        model: 'claude-opus-4-8',
        label: 'Claude Opus 4.8 · CLI'
      },
      {
        id: 'gateway:opus-5',
        provider: 'gateway',
        model: 'opus-5',
        label: 'Claude Opus 5 · CLI'
      }
    ])
    const { container } = await mount(mockApi)
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const model = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')
    const options = [...model!.options]

    expect(
      options.filter((option) => option.textContent === 'Claude Opus 5 · CLI · claude')
    ).toHaveLength(1)
    expect(options.map((option) => option.value)).toContain('claude:opus')
    expect(options.map((option) => option.value)).not.toContain('claude:opus-5')
    expect(options.map((option) => option.value)).toContain('claude:opus-4-8')
    expect(options.map((option) => option.value)).toContain('gateway:opus-5')
  })

  it('trie les modèles alphabétiquement par nom affiché avant le provider', async () => {
    const mockApi = api()
    mockApi.models.mockResolvedValue([
      { id: 'alpha:zulu', provider: 'alpha', model: 'zulu', label: 'Zulu 10' },
      { id: 'zeta:alpha', provider: 'zeta', model: 'alpha', label: 'alpha 2' },
      { id: 'middle:eclair', provider: 'middle', model: 'eclair', label: 'Éclair 3' }
    ])
    const { container } = await mount(mockApi)
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const model = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')

    expect([...model!.options].map((option) => option.textContent)).toEqual([
      'Modèle par défaut de l’app (dernier choisi dans le chat)',
      'alpha 2 · zeta',
      'Éclair 3 · middle',
      'Zulu 10 · alpha'
    ])
  })

  it('enregistre le modele par defaut comme binding dynamique sans modele fige', async () => {
    const { container, mockApi } = await mount()
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const title = container.querySelector<HTMLInputElement>('input[name="title"]')!
    const prompt = container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!
    const model = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        title,
        'Kaizen dynamique'
      )
      title.dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        prompt,
        'Diagnostique le dernier run.'
      )
      prompt.dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        model,
        'agent-studio-default'
      )
      model?.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const save = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Créer la tâche'
    )
    await act(async () => save?.click())

    expect(mockApi.taskManagerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: expect.objectContaining({ provider: 'agent-studio-default' })
      })
    )
    const payload = mockApi.taskManagerCreate.mock.calls[0][0]
    expect(payload.destination).not.toHaveProperty('model')
    expect(payload.destination).not.toHaveProperty('reasoningEffort')
  })

  it('crée une tâche depuis des champs structurés', async () => {
    const { container, mockApi } = await mount()
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const title = container.querySelector<HTMLInputElement>('input[name="title"]')!
    const prompt = container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        title,
        'Veille quotidienne'
      )
      title.dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        prompt,
        'Fais la veille.'
      )
      prompt.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const destination = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Destination'))
      ?.querySelector('select')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        destination,
        'new'
      )
      destination?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const model = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        model,
        'claude:sonnet'
      )
      model?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const effort = [...container.querySelectorAll('label')]
      .find((label) => label.querySelector('span')?.textContent === 'Effort')
      ?.querySelector('select')
    expect(effort?.disabled).toBe(false)
    expect(effort?.value).toBe('medium')
    expect([...effort!.options].map((option) => [option.value, option.textContent])).toEqual([
      ['low', 'Léger'],
      ['medium', 'Moyen'],
      ['high', 'Élevé']
    ])
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        effort,
        'high'
      )
      effort?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const save = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Créer la tâche'
    )
    await act(async () => save?.click())

    expect(mockApi.taskManagerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Veille quotidienne',
        prompt: 'Fais la veille.',
        destination: expect.objectContaining({
          kind: 'new',
          provider: 'claude',
          model: 'claude-sonnet',
          reasoningEffort: 'high'
        }),
        schedule: expect.objectContaining({
          startDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          time: expect.stringMatching(/^\d{2}:\d{2}$/)
        })
      })
    )
  })

  // Une tâche planifiée n'avait aucun dossier de travail réglable : son fil partait d'office dans le
  // dossier d'Autowin, et avec lui sur le Board et dans le village des collègues.
  it('règle le dossier de travail d’une conversation dédiée, et le garde quand le modèle change', async () => {
    const { container, mockApi } = await mount({
      ...api(),
      dossierPersonnel: vi.fn().mockResolvedValue('C:\\Users\\moi'),
      executionWorkspace: vi.fn().mockResolvedValue({ path: 'D:\\AutoWinOS' })
    } as ReturnType<typeof api>)
    const champ = (texte: string): HTMLSelectElement | null | undefined =>
      [...container.querySelectorAll('label')]
        .find((label) => label.querySelector('span')?.textContent === texte)
        ?.querySelector('select')
    const choisir = async (select: HTMLSelectElement | null | undefined, valeur: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
          select,
          valeur
        )
        select?.dispatchEvent(new Event('change', { bubbles: true }))
      })
    const ecrire = async (element: HTMLInputElement | HTMLTextAreaElement, valeur: string) =>
      act(async () => {
        const proto =
          element instanceof HTMLInputElement
            ? HTMLInputElement.prototype
            : HTMLTextAreaElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, valeur)
        element.dispatchEvent(new Event('input', { bubbles: true }))
      })
    const nouvelle = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => nouvelle?.click())
    await ecrire(container.querySelector<HTMLInputElement>('input[name="title"]')!, 'GC')
    await ecrire(container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!, '/gc')

    // Conversation existante : son dossier se règle dans le Chat, pas ici.
    expect(champ('Dossier de travail')).toBeUndefined()
    await choisir(champ('Destination'), 'new')
    const dossier = champ('Dossier de travail')
    expect(dossier?.value).toBe('')
    expect([...dossier!.options].map((option) => [option.value, option.textContent])).toEqual([
      ['', 'Par défaut · Autowin'],
      ['C:\\Users\\moi', '💻 This computer'],
      ['D:\\AutoWinOS', 'AutoWinOS · D:\\AutoWinOS']
    ])

    await choisir(dossier, 'C:\\Users\\moi')
    await choisir(champ('Modèle'), 'claude:sonnet')
    expect(champ('Dossier de travail')?.value).toBe('C:\\Users\\moi')
    const creer = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Créer la tâche'
    )
    await act(async () => creer?.click())

    expect(mockApi.taskManagerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: expect.objectContaining({
          kind: 'new',
          provider: 'claude',
          dossier: 'C:\\Users\\moi'
        })
      })
    )
  })

  it('propose les répétitions en minutes et en heures', async () => {
    const { container } = await mount()
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const recurrence = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Répétition'))
      ?.querySelector('select')

    expect([...recurrence!.options].map((option) => [option.value, option.textContent])).toEqual([
      ['none', 'Aucune'],
      ['minute', 'Minute(s)'],
      ['hour', 'Heure(s)'],
      ['day', 'Jour(s)'],
      ['week', 'Semaine(s)'],
      ['month', 'Mois']
    ])
  })

  it('propose exactement les providers dynamiques d’Agent Studio', async () => {
    const { container, mockApi } = await mount()
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const destination = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Destination'))
      ?.querySelector('select')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        destination,
        'new'
      )
      destination?.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const provider = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')
    expect([...provider!.options].map((option) => option.value)).toEqual([
      'agent-studio-default',
      'claude:sonnet',
      'ollama:qwen'
    ])
    expect(mockApi.roles).not.toHaveBeenCalled()
  })

  it('bloque une nouvelle conversation quand Agent Studio ne charge aucun provider', async () => {
    const mockApi = api()
    mockApi.conversations.mockResolvedValue([])
    mockApi.models.mockResolvedValue([])
    mockApi.providerStatus.mockResolvedValue([])
    const { container } = await mount(mockApi)
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())

    const provider = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')
    expect(provider?.disabled).toBe(true)
    expect(provider?.textContent).toContain('Aucun modèle chargé · connecte un fournisseur dans Settings › Providers')

    const title = container.querySelector<HTMLInputElement>('input[name="title"]')!
    const prompt = container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        title,
        'Tâche sans provider'
      )
      title.dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        prompt,
        'Impossible à envoyer.'
      )
      prompt.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Créer la tâche'
    )
    expect(save?.disabled).toBe(true)
    await act(async () => save?.click())

    expect(mockApi.taskManagerCreate).not.toHaveBeenCalled()
  })

  it('rafraichit chaque ressource seulement quand son propre scope change', async () => {
    let appEvent: ((event: { type: string; scope?: string }) => void) | undefined
    const mockApi = api()
    mockApi.onAppEvent.mockImplementation((listener) => {
      appEvent = listener
      return () => undefined
    })
    await mount(mockApi)

    expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(1)
    expect(mockApi.conversations).toHaveBeenCalledTimes(1)
    expect(mockApi.models).toHaveBeenCalledTimes(1)

    await act(async () => {
      appEvent?.({ type: 'refresh', scope: 'task-manager' })
      await vi.waitFor(() => expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(2))
    })
    expect(mockApi.conversations).toHaveBeenCalledTimes(1)
    expect(mockApi.models).toHaveBeenCalledTimes(1)

    await act(async () => {
      appEvent?.({ type: 'refresh', scope: 'roles' })
      await vi.waitFor(() => expect(mockApi.models).toHaveBeenCalledTimes(2))
    })
    expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(2)
    expect(mockApi.conversations).toHaveBeenCalledTimes(1)

    await act(async () => {
      appEvent?.({ type: 'refresh', scope: 'conversations' })
      await vi.waitFor(() => expect(mockApi.conversations).toHaveBeenCalledTimes(2))
    })
    expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(2)
    expect(mockApi.models).toHaveBeenCalledTimes(2)
  })

  it('ne laisse pas un echec initial tardif effacer un catalogue modeles plus recent', async () => {
    let appEvent: ((event: { type: string; scope?: string }) => void) | undefined
    const initialSnapshot =
      deferred<Awaited<ReturnType<ReturnType<typeof api>['taskManagerSnapshot']>>>()
    const mockApi = api()
    mockApi.taskManagerSnapshot.mockImplementationOnce(() => initialSnapshot.promise)
    mockApi.onAppEvent.mockImplementation((listener) => {
      appEvent = listener
      return () => undefined
    })
    const { container } = await mount(mockApi)
    mockApi.models.mockResolvedValueOnce([
      { id: 'ollama:fresh', provider: 'ollama', model: 'fresh' }
    ])

    await act(async () => {
      appEvent?.({ type: 'refresh', scope: 'roles' })
      await vi.waitFor(() => expect(mockApi.models).toHaveBeenCalledTimes(2))
    })
    await act(async () => initialSnapshot.reject(new Error('snapshot initial indisponible')))

    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())
    const destination = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Destination'))
      ?.querySelector('select')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        destination,
        'new'
      )
      destination?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const model = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')

    expect([...model!.options].map((option) => option.value)).toContain('ollama:fresh')
    expect(model?.disabled).toBe(false)
  })

  it("n'efface pas l'erreur d'un scope quand une autre ressource reussit", async () => {
    let appEvent: ((event: { type: string; scope?: string }) => void) | undefined
    const mockApi = api()
    mockApi.onAppEvent.mockImplementation((listener) => {
      appEvent = listener
      return () => undefined
    })
    const { container } = await mount(mockApi)
    mockApi.taskManagerSnapshot.mockRejectedValueOnce(new Error('snapshot live indisponible'))

    await act(async () => {
      appEvent?.({ type: 'refresh', scope: 'task-manager' })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="task-manager-load-error"]')).not.toBeNull()
    await act(async () => {
      appEvent?.({ type: 'refresh', scope: 'roles' })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockApi.models).toHaveBeenCalledTimes(2)

    expect(
      container.querySelector('[data-testid="task-manager-load-error"]')?.textContent
    ).toContain('snapshot live indisponible')
  })

  it('ignore un ancien rechargement qui termine après le catalogue le plus récent', async () => {
    type Model = { id: string; provider: string; model: string }
    let appEvent: ((event: { type: string; scope?: string }) => void) | undefined
    const stale = deferred<Model[]>()
    const fresh = deferred<Model[]>()
    const mockApi = api()
    mockApi.providerStatus.mockResolvedValue([])
    mockApi.onAppEvent.mockImplementation((listener) => {
      appEvent = listener
      return () => undefined
    })
    const { container } = await mount(mockApi)
    mockApi.models
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise)

    act(() => appEvent?.({ type: 'refresh', scope: 'roles' }))
    act(() => appEvent?.({ type: 'refresh', scope: 'roles' }))
    await act(async () => fresh.resolve([{ id: 'ollama:qwen', provider: 'ollama', model: 'qwen' }]))
    await act(async () =>
      stale.resolve([{ id: 'claude:sonnet', provider: 'claude', model: 'claude-sonnet' }])
    )

    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())
    const destination = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Destination'))
      ?.querySelector('select')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        destination,
        'new'
      )
      destination?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const provider = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')

    expect([...provider!.options].map((option) => option.value)).toEqual([
      'agent-studio-default',
      'ollama:qwen'
    ])
  })

  it('ne permet pas une nouvelle destination avec la liste périmée pendant une réactivation', async () => {
    type Model = { id: string; provider: string; model: string }
    const pending = deferred<Model[]>()
    const mockApi = api()
    const { container, root } = await mount(mockApi)
    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Nouvelle tâche')
    )
    await act(async () => newButton?.click())
    mockApi.models.mockImplementationOnce(() => pending.promise)
    mockApi.providerStatus.mockResolvedValue([])

    await act(async () => root.render(createElement(TaskManagerView, { active: false })))
    await act(async () => root.render(createElement(TaskManagerView, { active: true })))

    const destination = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Destination'))
      ?.querySelector('select')
    expect([...destination!.options].find((option) => option.value === 'new')?.disabled).toBe(true)

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        destination,
        'new'
      )
      destination?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const provider = [...container.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Modèle'))
      ?.querySelector('select')
    const save = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Créer la tâche'
    )
    expect(provider?.disabled).toBe(true)
    expect(save?.disabled).toBe(true)
    expect(mockApi.taskManagerCreate).not.toHaveBeenCalled()

    await act(async () => pending.resolve([]))
  })

  it('affiche un état de chargement au lieu des états vides tant que le snapshot est en attente', async () => {
    const pending = deferred<unknown>()
    const mockApi = api()
    mockApi.taskManagerSnapshot.mockImplementationOnce(() => pending.promise)

    const { container } = await mount(mockApi)

    expect(container.textContent).not.toContain('Aucune tâche')
    expect(container.textContent).not.toContain('Sélectionne ou crée une tâche')
    expect(
      container.querySelectorAll('[data-testid="task-manager-loading"]').length
    ).toBeGreaterThan(0)

    await act(async () =>
      pending.resolve({
        tasks: [],
        occurrences: [],
        alerts: [],
        scheduler: { running: false, nextWakeAt: null, relayAvailable: false }
      })
    )
  })

  it('affiche une bannière de chargement échoué quand l’IPC rejette', async () => {
    const mockApi = api()
    mockApi.taskManagerSnapshot.mockRejectedValueOnce(new Error('IPC coupé'))

    const { container } = await mount(mockApi)

    const banner = container.querySelector('[data-testid="task-manager-load-error"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('IPC coupé')
    expect(
      [...banner!.querySelectorAll('button')].some((button) => button.textContent === 'Réessayer')
    ).toBe(true)
  })

  it('signale un catalogue modèles indisponible au chargement initial', async () => {
    const mockApi = api()
    mockApi.models.mockRejectedValueOnce(new Error('catalogue indisponible'))

    const { container } = await mount(mockApi)

    const banner = container.querySelector('[data-testid="task-manager-load-error"]')
    expect(banner?.querySelector('strong')?.textContent).toBe('Chargement des modèles impossible')
    expect(banner?.textContent).toContain('catalogue indisponible')
    expect(
      [...banner!.querySelectorAll('button')].some((button) => button.textContent === 'Réessayer')
    ).toBe(true)

    await act(async () => {
      ;[...banner!.querySelectorAll('button')]
        .find((button) => button.textContent === 'Réessayer')
        ?.click()
    })

    expect(mockApi.models).toHaveBeenCalledTimes(2)
    expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(1)
    expect(mockApi.conversations).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="task-manager-load-error"]')).toBeNull()
  })

  it('retire une erreur initiale de snapshot après sa récupération ciblée', async () => {
    let appEvent: ((event: { type: string; scope?: string }) => void) | undefined
    const mockApi = api()
    mockApi.taskManagerSnapshot.mockRejectedValueOnce(new Error('snapshot initial indisponible'))
    mockApi.onAppEvent.mockImplementation((listener) => {
      appEvent = listener
      return () => undefined
    })

    const { container } = await mount(mockApi)
    expect(container.querySelector('[data-testid="task-manager-load-error"]')).not.toBeNull()

    await act(async () => {
      appEvent?.({ type: 'refresh', scope: 'task-manager' })
      await vi.waitFor(() => expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(2))
    })

    expect(container.querySelector('[data-testid="task-manager-load-error"]')).toBeNull()
    expect(container.textContent).toContain('Rapport du matin')
  })

  it('rappelle réellement le chargement au clic sur Réessayer', async () => {
    const mockApi = api()
    mockApi.taskManagerSnapshot.mockRejectedValueOnce(new Error('IPC coupé'))

    const { container } = await mount(mockApi)
    expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(1)

    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Réessayer'
    )
    await act(async () => retry?.click())

    expect(mockApi.taskManagerSnapshot).toHaveBeenCalledTimes(2)
    expect(mockApi.conversations).toHaveBeenCalledTimes(1)
    expect(mockApi.models).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="task-manager-load-error"]')).toBeNull()
    expect(container.textContent).toContain('Rapport du matin')
  })
  it('détaille chaque occurrence avec les métadonnées déjà stockées', async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.occurrences = [
      {
        id: 'task-1@2',
        taskId: 'task-1',
        scheduledFor: Date.parse('2026-08-03T07:30:00.000Z'),
        status: 'completed',
        mode: 'windows',
        claimedAt: Date.parse('2026-08-03T07:30:00.000Z'),
        startedAt: Date.parse('2026-08-03T07:30:00.000Z'),
        finishedAt: Date.parse('2026-08-03T07:32:05.000Z'),
        conversationId: 'conv-1',
        turnId: 'turn-9',
        trigger: 'watchdog',
        outcome: 'investigate',
        knownCostUsd: 0.42,
        totalTokens: 12_345,
        unpricedCalls: 1,
        requestedModel: 'haiku',
        resolvedModel: 'claude-haiku-4-5-20251001',
        missedCount: 3,
        watchdog: { context: 'ERROR relay down', depth: 1, source: 'file-match' }
      }
    ]
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)

    const { container } = await mount(mockApi)
    const meta = container.querySelector('[data-testid="task-manager-occurrence-meta"]')

    expect(meta?.textContent).toContain('À investiguer')
    expect(meta?.textContent).toContain('Réveil')
    expect(meta?.textContent).toContain('Durée 2 min 5 s')
    expect(meta?.textContent).toContain('0,42 $')
    expect(meta?.textContent).toContain('12 345 tokens')
    expect(meta?.textContent).toContain('1 appel non chiffré')
    expect(meta?.textContent).toContain('Modèle demandé : haiku')
    expect(meta?.textContent).toContain('Modèle exécuté : claude-haiku-4-5-20251001')
    expect(meta?.textContent).toContain('3 échéances agrégées')
    expect(meta?.textContent).toContain('ERROR relay down')
  })

  it("omet les métadonnées absentes plutôt que d'inventer", async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.occurrences = [
      {
        id: 'task-1@3',
        taskId: 'task-1',
        scheduledFor: Date.parse('2026-08-03T07:30:00.000Z'),
        status: 'claimed',
        mode: 'windows',
        claimedAt: Date.parse('2026-08-03T07:30:00.000Z')
      }
    ]
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)

    const { container } = await mount(mockApi)
    const occurrence = container.querySelector('.task-manager-occurrence')

    expect(occurrence?.textContent).not.toContain('Durée')
    expect(occurrence?.textContent).not.toContain('échéances agrégées')
    expect(occurrence?.textContent).not.toContain('undefined')
    expect(occurrence?.querySelector('[data-testid="task-manager-occurrence-open"]')).toBeNull()
  })

  it('ouvre la conversation de preuve avec son tour quand ils existent', async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.occurrences = [
      {
        id: 'task-1@4',
        taskId: 'task-1',
        scheduledFor: 1,
        status: 'completed',
        mode: 'windows',
        claimedAt: 1,
        conversationId: 'conv-1',
        turnId: 'turn-9'
      }
    ]
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)
    const onOpenConversation = vi.fn()

    const { container } = await mount(mockApi, { onOpenConversation })
    const open = container.querySelector<HTMLButtonElement>(
      '[data-testid="task-manager-occurrence-open"]'
    )
    expect(open?.textContent).toContain('Ouvrir la conversation')
    await act(async () => open?.click())

    expect(onOpenConversation).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      turnId: 'turn-9'
    })
  })

  it("n'envoie pas de tour fictif quand l'occurrence n'en a pas", async () => {
    const mockApi = api()
    const snapshot = await mockApi.taskManagerSnapshot()
    snapshot.occurrences = [
      {
        id: 'task-1@5',
        taskId: 'task-1',
        scheduledFor: 1,
        status: 'completed',
        mode: 'windows',
        claimedAt: 1,
        conversationId: 'conv-1'
      }
    ]
    mockApi.taskManagerSnapshot.mockResolvedValue(snapshot)
    const onOpenConversation = vi.fn()

    const { container } = await mount(mockApi, { onOpenConversation })
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="task-manager-occurrence-open"]')
        ?.click()
    )

    expect(onOpenConversation).toHaveBeenCalledWith({ conversationId: 'conv-1' })
  })
})
