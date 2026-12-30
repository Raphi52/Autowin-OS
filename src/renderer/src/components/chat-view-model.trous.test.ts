import { describe, expect, it, vi } from 'vitest'
import type { OrchStep } from './chat-view-model'
import {
  RAISONNEMENT_MAX,
  ajouterRaisonnementDePipeline,
  buildOrchestratorModelGroups,
  dansLeCatalogue,
  densiteSuivante,
  libelleDensite,
  matchSlashCommands,
  porteUneOrchestrationOuverte,
  settleOrchestrationOnRunEnd,
  traitsDensite,
  compenserRetrecissementDuFil,
  completerChoixDePipeline,
  costByModel,
  costEqTier,
  doitRattraperApresReapparition,
  doitSuivreLeBas,
  formatTokens,
  groupSubagentSteps,
  indexDeLaBulleQuiPorte,
  isChatNearBottom,
  libelleCoutDuTour,
  noterChoixDePipeline,
  parseBtw,
  reduceScopedLiveRuns,
  resolveChatRuntimeIdentity,
  scrollChatToBottom,
  skillSlashCommands,
  turnCostEq
} from './chat-view-model'

/** Un fournisseur ne rend pas toujours les deux compteurs : celui qui manque vaut zéro. */
describe('turnCostEq — compteur absent', () => {
  it.each([
    [{ inputTokens: 3000 }, 3000],
    [{ outputTokens: 500 }, 2500],
    [{}, 0],
    [null, 0]
  ])('%j → %i', (usage, attendu) => {
    expect(turnCostEq(usage)).toBe(attendu)
  })
})

type Parts = Parameters<typeof noterChoixDePipeline>[0]
type Ligne = Parameters<typeof noterChoixDePipeline>[1]
const orchestration = (...pipeline: Ligne[]): Parts =>
  [{ kind: 'action', name: 'orchestrate', pipeline }] as unknown as Parts
const lignes = (parts: Parts): Ligne[] => (parts[0] as unknown as { pipeline: Ligne[] }).pipeline
const etape = (champs: Partial<OrchStep>): OrchStep =>
  ({ step: 'exec', status: 'completed', ...champs }) as OrchStep

describe('lignes du pipeline', () => {
  it('la même ligne ne se répète pas, un seul champ différent en ouvre une autre', () => {
    const seul = (choix: Partial<Ligne>): number =>
      lignes(
        noterChoixDePipeline(
          orchestration({ phase: 'build', role: 'r', provider: 'p', model: 'm' } as Ligne),
          { phase: 'build', role: 'r', provider: 'p', model: 'm', ...choix } as Ligne
        )
      ).length
    expect(seul({})).toBe(1)
    for (const champ of ['phase', 'role', 'provider', 'model'] as const) {
      expect(seul({ [champ]: 'autre' }), champ).toBe(2)
      expect(seul({ [champ]: undefined }), champ).toBe(2)
    }
  })

  it('le raisonnement garde sa fin à partir du premier caractère de trop', () => {
    const cumul = (n: number): string =>
      lignes(
        ajouterRaisonnementDePipeline(
          orchestration({ phase: 'build' } as Ligne),
          'x'.repeat(n),
          'build'
        )
      )[0]!.raisonnement!
    expect(cumul(RAISONNEMENT_MAX)).toHaveLength(RAISONNEMENT_MAX)
    expect(cumul(RAISONNEMENT_MAX + 1)).toHaveLength(RAISONNEMENT_MAX)
    const debute = ajouterRaisonnementDePipeline(
      orchestration({ phase: 'build' } as Ligne),
      'je lis',
      'build'
    )
    expect(lignes(debute)[0]!.raisonnement).toBe('je lis')
  })

  it('un rendu rejoint la ligne exacte (phase et modèle), y compris la première', () => {
    const deux = orchestration(
      { phase: 'build', model: 'a' } as Ligne,
      { phase: 'build', model: 'b' } as Ligne
    )
    const rendre = (model: string): unknown[] =>
      lignes(
        completerChoixDePipeline(deux, etape({ detail: 'phase build', model, text: 'fini' }))
      ).map((l) => l.outcome)
    expect(rendre('a')).toEqual(['fini', undefined])
    expect(rendre('b')).toEqual([undefined, 'fini'])
  })

  it('refuse un rendu ambigu dans sa phase, mais suit le modèle quand la phase est inconnue', () => {
    const deux = orchestration(
      { phase: 'build', model: 'a' } as Ligne,
      { phase: 'build', model: 'b' } as Ligne,
      { phase: 'kaizen', model: 'c' } as Ligne
    )
    const ambigu = etape({ detail: 'phase build', model: 'c', text: 'fini' })
    expect(completerChoixDePipeline(deux, ambigu)).toBe(deux)
    const autrePhase = etape({ detail: 'phase clean', model: 'c', text: 'fini' })
    expect(lignes(completerChoixDePipeline(deux, autrePhase))[2]!.outcome).toBe('fini')
  })

  it('le contrôle final trouve sa ligne sans phase déclarée, une étape sans détail prend son nom', () => {
    const parts = orchestration({ phase: 'gate' } as Ligne, { phase: 'judge' } as Ligne)
    const controle = completerChoixDePipeline(
      parts,
      etape({ step: 'gate', detail: 'BLOQUÉ : preuve manquante' } as Partial<OrchStep>)
    )
    expect(lignes(controle)[0]!.outcome).toBe('BLOQUÉ : preuve manquante')
    const juge = completerChoixDePipeline(
      parts,
      etape({ step: 'judge', text: 'refusé' } as Partial<OrchStep>)
    )
    expect(lignes(juge)[1]!.outcome).toBe('refusé')
  })

  it('la bulle cherchée peut être la toute première du fil', () => {
    const fil = [
      { role: 'assistant', parts: [] },
      { role: 'user', content: 'précision' }
    ]
    expect(indexDeLaBulleQuiPorte(fil, () => true)).toBe(0)
    expect(indexDeLaBulleQuiPorte(fil, () => false)).toBe(-1)
  })
})

describe('membres d’un même essai et commandes', () => {
  it('deux membres se comparent, un seul reste une étape simple', () => {
    const a = etape({ model: 'a', detail: 'phase build' })
    const b = etape({ model: 'b', detail: 'phase build' })
    expect(groupSubagentSteps([a]).map((g) => g.kind)).toEqual(['single'])
    expect(groupSubagentSteps([a, b])).toEqual([{ kind: 'fanout', key: ':build', steps: [a, b] }])
  })

  it('« /btw » seul est reconnu avec un texte vide', () => {
    expect(parseBtw('/btw')).toEqual({ isBtw: true, body: '' })
    expect(parseBtw('btw')).toEqual({ isBtw: false, body: '' })
  })

  it('une skill garde 90 caractères, le 91e la coupe ; sans description elle n’en invente pas', () => {
    const lire = (description?: string): unknown =>
      skillSlashCommands([{ id: 'xyz', description }])[0]
    expect(lire('a'.repeat(90))).toMatchObject({ hint: 'a'.repeat(90) })
    expect(lire('a'.repeat(91))).toMatchObject({ hint: `${'a'.repeat(89)}…` })
    expect(lire()).toEqual({ name: 'xyz', hint: 'Skill', insert: '/xyz ' })
  })
})

describe('chiffres affichés', () => {
  it.each([
    [999, '999 tokens'],
    [1_000, '1k tokens'],
    [999_999, '1000k tokens'],
    [1_000_000, '1.0M tokens'],
    [1_000_000_000, '1.0G tokens']
  ])('%i tokens s’écrit « %s »', (n, attendu) => {
    expect(formatTokens(n)).toBe(attendu)
  })

  it('un coût d’un centime a deux décimales, en dessous quatre', () => {
    expect(libelleCoutDuTour(0.01)).toMatch(/0[.,]01(?!0)/)
    expect(libelleCoutDuTour(0.009)).toMatch(/0[.,]0090/)
    expect(libelleCoutDuTour(0)).toBeUndefined()
  })

  it('le palier d’un tour change à la valeur exacte du seuil', () => {
    expect([17_999, 18_000, 46_999, 47_000].map((n) => costEqTier(n).dotClass)).toEqual([
      'st-ok',
      'st-warn',
      'st-warn',
      'st-err'
    ])
  })

  it('une étape sans prix ni compteur vaut zéro et reste comptée comme non chiffrée', () => {
    expect(
      costByModel([etape({ model: 'm' }), etape({ model: 'm', costUsd: 2, tokens: 5 })])
    ).toEqual([{ model: 'm', costUsd: 2, count: 2, unpricedTokens: 0, unpricedCalls: 1 }])
    const tri = costByModel([
      etape({ model: 'muet' }),
      etape({ model: 'cher', costUsd: 1, tokens: 1 })
    ])
    expect(tri.map((l) => l.model)).toEqual(['cher', 'muet'])
  })
})

describe('modèle affiché', () => {
  const versions = (...ids: string[]): string[] =>
    buildOrchestratorModelGroups(
      ids.map((model) => ({
        id: `claude/${model}`,
        provider: 'claude',
        model,
        label: model,
        reasoningEfforts: ['high'],
        defaultReasoningEffort: 'high'
      })) as unknown as Parameters<typeof buildOrchestratorModelGroups>[0]
    ).groups.flatMap((g) => g.options.map((m) => m.model))

  it('garde la version la plus récente, majeure puis mineure, quel que soit l’ordre', () => {
    for (const [ancienne, recente] of [
      ['claude-opus-4-8', 'claude-opus-5-1'],
      ['claude-opus-5-1', 'claude-opus-5-2']
    ]) {
      expect(versions(ancienne!, recente!)).toEqual([recente])
      expect(versions(recente!, ancienne!)).toEqual([recente])
    }
  })

  it('un rôle sans modèle ni effort s’affiche « default » et « auto »', () => {
    const topologie = {
      orchestrator: { provider: 'claude', modelId: 'x', reasoningEffort: 'high' }
    } as Parameters<typeof resolveChatRuntimeIdentity>[0]
    type Role = NonNullable<Parameters<typeof resolveChatRuntimeIdentity>[2]>
    expect(resolveChatRuntimeIdentity(topologie, [], { provider: 'codex' } as Role)).toMatchObject({
      model: 'default',
      reasoningEffort: 'auto'
    })
    expect(
      resolveChatRuntimeIdentity(topologie, [], {
        provider: 'codex',
        model: 'gpt',
        reasoningEffort: 'low'
      } as Role)
    ).toMatchObject({ model: 'gpt', reasoningEffort: 'low' })
  })
})

describe('texte reçu en direct', () => {
  it('le premier morceau ouvre le texte, le suivant s’y ajoute', () => {
    const evenement = (delta: string): Parameters<typeof reduceScopedLiveRuns>[1] =>
      ({ type: 'delta', convId: 'c', delta }) as Parameters<typeof reduceScopedLiveRuns>[1]
    const depart = { c: { convId: 'c', task: 't', steps: [], status: 'running' } }
    const un = reduceScopedLiveRuns(
      depart as unknown as Parameters<typeof reduceScopedLiveRuns>[0],
      evenement('bon')
    )
    expect(un.c!.liveText).toBe('bon')
    expect(reduceScopedLiveRuns(un, evenement('jour')).c!.liveText).toBe('bonjour')
  })
})

describe('position de lecture', () => {
  const metrics = (scrollTop: number, clientHeight = 100, scrollHeight = 1000) => ({
    scrollTop,
    clientHeight,
    scrollHeight
  })

  it('le bas tolère 72 px pile', () => {
    expect(isChatNearBottom(metrics(828))).toBe(true)
    expect(isChatNearBottom(metrics(827))).toBe(false)
  })

  it('le suivi tient tant que la position ne recule pas, même immobile', () => {
    const suivre = (top: number): boolean =>
      doitSuivreLeBas({ suivaitLeBas: true, precedentTop: 50, top, nearBottom: false })
    expect([suivre(49), suivre(50), suivre(51)]).toEqual([false, true, true])
  })

  it('ne rattrape que le passage de caché à visible', () => {
    const rattraper = (hauteurPrecedente: number, hauteur: number): boolean =>
      doitRattraperApresReapparition({
        suivaitLeBas: true,
        hauteurPrecedente,
        metrics: metrics(0, hauteur)
      })
    expect(rattraper(0, 100)).toBe(true)
    expect(rattraper(1, 100)).toBe(false)
    expect(rattraper(0, 0)).toBe(false)
  })

  it('compense un pixel perdu, rien quand la hauteur n’a pas bougé ou qu’on est au bas', () => {
    const compenser = (avant: number, m = metrics(500)): number | null =>
      compenserRetrecissementDuFil({ suivaitLeBas: true, hauteurPrecedente: avant, metrics: m })
    expect(compenser(101)).toBe(501)
    expect(compenser(100)).toBeNull()
    expect(compenser(150, metrics(900))).toBeNull()
  })

  describe('descente vers le dernier message', () => {
    /** Descente jouée image par image : chaque relevé de position est rendu tel quel. */
    function descendre(tops: number[], lecteur?: () => boolean): [number, boolean[]] {
      let image = -1
      const sauts = vi.fn()
      const arrivees: boolean[] = []
      const file: (() => void)[] = []
      const element = {
        clientHeight: 100,
        scrollHeight: 1000,
        scrollTop: 0,
        scrollTo: sauts
      }
      const suivante = (cb: () => void): void => void file.push(cb)
      const avancer = (): void => {
        image += 1
        element.scrollTop = tops[Math.min(image, tops.length - 1)]!
      }
      avancer()
      scrollChatToBottom(element, suivante, 40, (ok) => arrivees.push(ok), lecteur, suivante)
      while (file.length && image < tops.length - 1) {
        avancer()
        file.shift()!()
      }
      return [sauts.mock.calls.length, arrivees]
    }

    it('un recul de 4 px est du bruit, 5 px rendent la main au lecteur', () => {
      expect(descendre([900, 896])[1]).toEqual([])
      expect(descendre([900, 700])[1]).toEqual([false])
      expect(descendre([900, 895])[1]).toEqual([true])
    })

    it('un retour brutal tout en haut est corrigé une fois, à 4 px près', () => {
      expect(descendre([900, 4])).toEqual([2, []])
      expect(descendre([900, 5])).toEqual([1, [false]])
    })

    it('un recul depuis une position d’une hauteur pile n’est pas un retour brutal', () => {
      expect(descendre([101, 0])).toEqual([2, []])
      expect(descendre([100, 0])).toEqual([1, [false]])
    })
  })
})

describe('l’orchestration ouverte est la seule touchée', () => {
  const action = (champs: Record<string, unknown>): Parts[number] =>
    ({ kind: 'action', name: 'orchestrate', ...champs }) as unknown as Parts[number]
  const texte = { kind: 'text', text: 'suite' } as unknown as Parts[number]

  it('la fin d’un run la clôt à travers le texte qui suit, vert ou rouge', () => {
    for (const statut of ['green', 'red'] as const)
      expect(settleOrchestrationOnRunEnd([action({}), texte], statut)).toEqual([
        action({ ok: statut === 'green' }),
        texte
      ])
  })

  it('déjà rendue, interrompue ou absente, rien ne bouge', () => {
    for (const parts of [[action({ ok: true })], [action({ interrupted: true })], [texte]])
      expect(settleOrchestrationOnRunEnd(parts, 'red')).toBe(parts)
  })

  it('un message dit s’il en porte une encore ouverte', () => {
    const porte = (...parts: Parts): boolean => porteUneOrchestrationOuverte({ parts } as never)
    expect(porte(action({}), texte)).toBe(true)
    expect(porte(action({ ok: false }))).toBe(false)
    expect(porte(action({ interrupted: true }))).toBe(false)
    expect(porte(texte, action({ name: 'ask' }))).toBe(false)
  })

  it('la consigne envoyée est gardée avec sa ligne, une consigne seule n’en ouvre pas', () => {
    const parts = orchestration()
    const avec = noterChoixDePipeline(parts, { phase: 'build', prompt: 'Lis' } as Ligne)
    expect(lignes(avec)).toEqual([{ phase: 'build', prompt: 'Lis' }])
    expect(lignes(noterChoixDePipeline(parts, { phase: 'build' } as Ligne))).toEqual([
      { phase: 'build' }
    ])
    expect(noterChoixDePipeline(parts, { prompt: 'Lis' } as Ligne)).toBe(parts)
  })
})

describe('regrouper les étapes', () => {
  it('garde l’ordre quand une étape simple coupe deux essais ; les juges se regroupent', () => {
    const essai = (model: string): OrchStep => etape({ model, detail: 'phase build' })
    const coupe = etape({ step: 'gate' })
    const juge = (model: string): OrchStep => etape({ model, role: 'judge' } as never)
    const [a, b, c, j, k] = [essai('a'), essai('b'), essai('c'), juge('x'), juge('y')]
    expect(groupSubagentSteps([a, b, coupe, c, j, k])).toEqual([
      { kind: 'fanout', key: ':build', steps: [a, b] },
      { kind: 'single', step: coupe },
      { kind: 'single', step: c },
      { kind: 'fanout', key: 'judge', steps: [j, k] }
    ])
  })
})

describe('commandes proposées', () => {
  const skill = (name: string): Parameters<typeof matchSlashCommands>[1] => [
    { name, hint: name, insert: `/${name} ` }
  ]
  const noms = (saisie: string, skills = skill('Relire')): string[] =>
    matchSlashCommands(saisie, skills).map((c) => c.name)

  it('filtre par le début du nom, sans tenir compte des majuscules, et seulement au début', () => {
    expect(noms('/')).toEqual(['council', 'Relire'])
    expect(noms('/RE')).toEqual(['Relire'])
    expect(noms('bonjour')).toEqual([])
    expect(noms('/relire le')).toEqual([])
  })

  it('une skill ne double jamais une commande intégrée', () => {
    expect(noms('/co', skill('Council'))).toEqual(['council'])
  })

  it('une skill désactivée ou au nom illisible n’est pas proposée', () => {
    expect(skillSlashCommands([{ id: 'a', enabled: false }, { id: 'b c' }])).toEqual([])
  })
})

describe('rangement des modèles', () => {
  type Modeles = Parameters<typeof buildOrchestratorModelGroups>[0]
  const groupes = (provider: string, ...ids: string[]): [string, string[]][] =>
    buildOrchestratorModelGroups(
      ids.map((model) => ({
        id: `${provider}/${model}`,
        provider,
        model,
        label: model,
        reasoningEfforts: []
      })) as unknown as Modeles
    ).groups.map((g) => [g.label, g.options.map((o) => o.model)])

  it.each([
    ['claude-opus-5', 'Anthropic'],
    ['gpt-6', 'ChatGPT'],
    ['codex-mini', 'ChatGPT'],
    ['gemini-3', 'Google'],
    ['gemma-3', 'Google'],
    ['kimi-k2', 'Kimi (Moonshot)'],
    ['mimo-v2', 'Xiaomi'],
    ['xiaomi-v2', 'Xiaomi'],
    ['glm-5', 'Z.ai'],
    ['zai-5', 'Z.ai'],
    ['z-ai-5', 'Z.ai'],
    ['llama-4', 'Meta (Llama)'],
    ['qwen-3', 'Qwen'],
    ['grok-4', 'xAI (Grok)'],
    ['deepseek-v4', 'DeepSeek'],
    ['mistral-large', 'Mistral']
  ])('%s se range chez %s', (modele, editeur) => {
    expect(groupes('openrouter', modele)).toEqual([[editeur, [modele]]])
  })

  it('un modèle inconnu va dans les autres, en dernier', () => {
    const rangs = groupes('openrouter', 'inconnu', 'qwen-3', 'gpt-6', 'claude-opus-5')
    expect(rangs.map(([, m]) => m[0])).toEqual(['claude-opus-5', 'gpt-6', 'qwen-3', 'inconnu'])
  })

  it('un modèle retrouvé l’est par son nom ou son identifiant, chez le bon fournisseur', () => {
    const catalogue = [
      { id: 'a/m', provider: 'a', model: 'm' },
      { id: 'b/m', provider: 'b', model: 'm' }
    ] as unknown as Modeles
    expect(dansLeCatalogue({ provider: 'b', model: 'm' }, catalogue)).toBe(catalogue[1])
    expect(dansLeCatalogue({ provider: 'a', model: 'a/m' }, catalogue)).toBe(catalogue[0])
    expect(dansLeCatalogue({ provider: 'c', model: 'm' }, catalogue)).toBeUndefined()
    expect(dansLeCatalogue({ provider: 'a' }, catalogue)).toBeUndefined()
    expect(dansLeCatalogue(null, catalogue)).toBeUndefined()
  })
})

describe('densité de l’affichage', () => {
  it('tourne sur trois crans, chacun avec son nom et son dessin', () => {
    const crans = ['compact', 'normal', 'detail'] as const
    expect(crans.map(densiteSuivante)).toEqual(['normal', 'detail', 'compact'])
    expect(new Set(crans.map(libelleDensite)).size).toBe(3)
    expect(crans.map((c) => traitsDensite(c).length)).toEqual([4, 3, 2])
  })
})
