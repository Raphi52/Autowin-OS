// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  arreterPourCeFil,
  avancementDuFil,
  basculerModeAutoPour,
  programmerRelanceAuto,
  useBoucleAuto,
  type BoucleAutoCtx,
  type DernierRenduDuChat
} from './chat-view-boucle-auto'
import { attenteFichierAReprendre, MAX_RELANCES_DIFFEREES, signatureTour } from './chat-auto-mode'
import { avisAttenteAuto, optionsDeSuiteAuto, type AttenteAuto } from './chat-view-mode-auto'
import type { Msg } from './chat-view-types'
import { etat, fauxCtx, monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof useBoucleAuto>[0]
const MIN = 60_000
const SUITE = 'Lance le test suivant sur src/main'
const ATTENTE = 'Quand D:/nuit/fin.txt existe, compare les notes'
const humain = (t: string): Msg => ({ role: 'user', content: t, ts: Date.now() }) as Msg
const reponse = (prompt: string, turnId = 't1'): Msg => {
  const texte = `✅ Fait\n- étape\n⏳ Reste à faire\n- suite\n👉 Recommandé\n- suite\n\nAUTOWIN_PROMPT_V1: ${prompt}`
  return {
    role: 'assistant',
    content: texte,
    turnId,
    parts: [{ kind: 'text', text: texte }]
  } as unknown as Msg
}
const fil = (prompt: string): Msg[] => [humain('Répare le menu'), reponse(prompt)]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 5, 12))
  window.localStorage.clear()
  poserPont({})
})
afterEach(() => {
  vi.useRealTimers()
  delete (window as unknown as Record<string, unknown>).api
})

/** Le fil affiché est conv-1 ; tout le reste se précise dans `over`. */
function contexte(over: Partial<Ctx> = {}, rendu: Partial<DernierRenduDuChat> = {}): Ctx {
  const send = vi.fn(async () => {})
  const base: Partial<Ctx> = {
    activeId: 'conv-1',
    autoActif: true,
    autoAllumageManuelRef: { current: false },
    autoArmePour: () => true,
    autoConvs: new Set(['*']),
    autoDiffereesRef: { current: new Map() },
    autoEssaisRef: { current: new Map() },
    autoEtatsRef: { current: new Map() },
    autoFilAmorceRef: { current: null },
    autoProgrammeesRef: { current: new Map() },
    autoRepriseApresRedemarrageRef: { current: false },
    autoSuiviesRef: { current: new Set() },
    autoTic: 0,
    brouillonPresent: false,
    busy: false,
    busyConversations: new Set(),
    busyConversationsRef: { current: new Set() },
    convsRef: { current: [] },
    depotPresent: true,
    gardeChaine: () => ({ quotaHebdoPct: 0, toursAutoDAffilee: 0 }) as never,
    liveMessagesRef: { current: new Map() },
    messages: [],
    queueRef: { current: new Map() },
    send,
    ...over
  }
  return fauxCtx<Ctx>({
    ...base,
    dernierRendu: {
      current: {
        activeId: base.activeId ?? null,
        autoArmePour: base.autoArmePour!,
        brouillonPresent: false,
        messages: base.messages!,
        send: base.send!,
        ...rendu
      }
    }
  })
}
const lancer = (ctx: Ctx): ReturnType<typeof monterCrochet> =>
  monterCrochet(() => useBoucleAuto(ctx))

describe('le fil affiché', () => {
  it('sa réponse déjà là à l’ouverture ne part pas toute seule', () => {
    const ctx = contexte({ messages: fil(SUITE) })
    const { demonter } = lancer(ctx)
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.autoFilAmorceRef.current).toBe('conv-1')
    demonter()
  })

  it.each(['autoAllumageManuelRef', 'autoRepriseApresRedemarrageRef'] as const)(
    '%s la laisse partir, une seule fois',
    (drapeau) => {
      const ctx = contexte({ messages: fil(SUITE), [drapeau]: { current: true } })
      const { demonter } = lancer(ctx)
      expect(ctx.send).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(SUITE),
        optionsDeSuiteAuto()
      )
      expect(ctx[drapeau].current).toBe(false)
      expect(avancementDuFil(ctx, 'conv-1').tour).toBe(signatureTour(ctx.messages))
      demonter()
      lancer(ctx).demonter()
      expect(ctx.send).toHaveBeenCalledOnce()
    }
  )

  it('un fil encore vide n’est pas marqué comme déjà traité', () => {
    const ctx = contexte()
    lancer(ctx).demonter()
    expect(ctx.autoFilAmorceRef.current).toBeNull()
  })

  it.each([{ autoActif: false }, { activeId: null }, { busy: true }, { brouillonPresent: true }])(
    'n’envoie rien avec %o',
    (over) => {
      const ctx = contexte({
        messages: fil(SUITE),
        autoAllumageManuelRef: { current: true },
        ...over
      })
      lancer(ctx).demonter()
      expect(ctx.send).not.toHaveBeenCalled()
    }
  )

  it('une attente de fichier se reprend à l’ouverture, et se dit', () => {
    const ctx = contexte({ messages: fil(ATTENTE) })
    lancer(ctx).demonter()
    expect(ctx.autoProgrammeesRef.current.has('conv-1')).toBe(true)
    expect(ctx.setAppNotice).toHaveBeenCalledWith({
      text: avisAttenteAuto({ fichier: 'D:/nuit/fin.txt' } as AttenteAuto)
    })
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it.each([
    [
      'déjà surveillée',
      { autoProgrammeesRef: { current: new Map([['conv-1', { minuteur: 1 }]]) } }
    ],
    [
      'à bout de relances',
      { autoDiffereesRef: { current: new Map([['conv-1', MAX_RELANCES_DIFFEREES]]) } }
    ]
  ])('une attente de fichier %s ne repart pas', (_cas, over) => {
    const ctx = contexte({ messages: fil(ATTENTE), ...over })
    lancer(ctx).demonter()
    expect(ctx.annulerRelanceProgrammee).not.toHaveBeenCalled()
  })

  it('au plafond des attentes, la chaîne s’arrête en le disant', () => {
    const ctx = contexte({
      messages: fil(ATTENTE),
      autoAllumageManuelRef: { current: true },
      autoDiffereesRef: { current: new Map([['conv-1', MAX_RELANCES_DIFFEREES]]) }
    })
    lancer(ctx).demonter()
    expect(ctx.desarmerAuto).toHaveBeenCalledWith('conv-1')
  })
})

describe('les autres fils armés', () => {
  const autre = (over: Partial<Ctx> = {}, messages = fil(SUITE)): Ctx =>
    contexte({
      autoSuiviesRef: { current: new Set(['conv-2']) },
      liveMessagesRef: { current: new Map([['conv-2', messages]]) },
      ...over
    })

  it('un fil suivi qui a fini envoie sa suite dans SON fil', () => {
    const ctx = autre()
    lancer(ctx).demonter()
    expect(ctx.send).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(SUITE),
      optionsDeSuiteAuto('conv-2')
    )
    expect(ctx.autoSuiviesRef.current.has('conv-2')).toBe(false)
  })

  it('un fil dont le tour tourne est suivi, et attend sa fin', () => {
    const ctx = autre({
      autoSuiviesRef: { current: new Set() },
      busyConversations: new Set(['conv-2'])
    })
    lancer(ctx).demonter()
    expect([...ctx.autoSuiviesRef.current]).toEqual(['conv-2'])
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it.each([
    ['∞ éteint pour lui', { autoArmePour: (id: string | null | undefined) => id !== 'conv-2' }],
    ['aucun fil armé', { autoConvs: new Set<string>() }],
    ['le fil affiché', { activeId: 'conv-2' }],
    ['des messages en file', { queueRef: { current: new Map([['conv-2', [{}]]]) } as never }]
  ])('rien ne part : %s', (_cas, over) => {
    const ctx = autre(over)
    lancer(ctx).demonter()
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('une file vide ne retient rien', () => {
    const ctx = autre({ queueRef: { current: new Map([['conv-2', []]]) } as never })
    lancer(ctx).demonter()
    expect(ctx.send).toHaveBeenCalledOnce()
  })

  it('une attente de fichier est programmée sans avis : on ne regarde pas ce fil', () => {
    const ctx = autre({}, fil(ATTENTE))
    lancer(ctx).demonter()
    expect(ctx.autoProgrammeesRef.current.has('conv-2')).toBe(true)
    expect(ctx.setAppNotice).not.toHaveBeenCalled()
  })

  it('le dernier fragment en retard est attendu cinq fois, 400 ms chaque, jamais six', () => {
    const tic = etat(0)
    const ctx = autre({ setAutoTic: tic.poser as never }, [])
    for (let essai = 1; essai <= 6; essai++) {
      ctx.autoSuiviesRef.current.add('conv-2')
      lancer(ctx).demonter()
      vi.advanceTimersByTime(399)
      expect(tic.valeur).toBe(Math.min(essai - 1, 5))
      vi.advanceTimersByTime(1)
      expect(tic.valeur).toBe(Math.min(essai, 5))
    }
    expect(ctx.autoSuiviesRef.current.has('conv-2')).toBe(false)
  })
})

describe('la surveillance programmée', () => {
  function programmer(
    over: Partial<Ctx> = {},
    rendu: Partial<DernierRenduDuChat> = {}
  ): { ctx: Ctx; attente: AttenteAuto; existe: ReturnType<typeof vi.fn> } {
    const messages = fil(ATTENTE)
    const existe = vi.fn(async () => true as boolean | null)
    poserPont({ fichierExiste: existe })
    const ctx = contexte({ messages, ...over }, rendu)
    // L'attente telle que l'app la décide, sonnée au bout d'une minute.
    const decidee = attenteFichierAReprendre({
      actif: true,
      occupe: false,
      fil: messages,
      brouillonPresent: false,
      depotPresent: true
    })!
    const attente: AttenteAuto = { ...decidee, echeance: Date.now() + MIN }
    programmerRelanceAuto(ctx, 'conv-1', attente)
    return { ctx, attente, existe }
  }
  it('compte une attente de plus, retire l’ancienne et marque le tour', () => {
    const { ctx, attente } = programmer({
      autoDiffereesRef: { current: new Map([['conv-1', 2]]) }
    })
    expect(ctx.annulerRelanceProgrammee).toHaveBeenCalledWith('conv-1')
    expect(ctx.autoDiffereesRef.current.get('conv-1')).toBe(3)
    expect(avancementDuFil(ctx, 'conv-1').tour).toBe(attente.signature)
    expect(programmer().ctx.autoDiffereesRef.current.get('conv-1')).toBe(1)
  })

  it('envoie la suite à l’échéance quand le fichier existe, depuis le dossier du projet', async () => {
    const { ctx, existe, attente } = programmer({
      convsRef: { current: [{ id: 'conv-1', projectPath: ' D:/projet ' }] } as never
    })
    await vi.advanceTimersByTimeAsync(MIN - 1)
    expect(existe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(existe).toHaveBeenCalledWith('D:/nuit/fin.txt', 'D:/projet')
    expect(ctx.send).toHaveBeenCalledExactlyOnceWith(attente.texte, optionsDeSuiteAuto('conv-1'))
    expect(avancementDuFil(ctx, 'conv-1').prompt).toBe(attente.texte)
    expect(ctx.autoSuiviesRef.current.has('conv-1')).toBe(true)
    expect(ctx.autoProgrammeesRef.current.size).toBe(0)
  })

  it('un projet au chemin vide compte comme aucun projet', async () => {
    const { existe } = programmer({
      convsRef: { current: [{ id: 'conv-1', projectPath: '  ' }] } as never
    })
    await vi.advanceTimersByTimeAsync(MIN)
    expect(existe).toHaveBeenCalledWith('D:/nuit/fin.txt', undefined)
  })

  it.each([
    ['∞ éteint', {}, { autoArmePour: () => false }],
    ['un tour en cours', { busyConversationsRef: { current: new Set(['conv-1']) } }, {}],
    ['un message en file', { queueRef: { current: new Map([['conv-1', [{}]]]) } as never }, {}],
    ['un brouillon à l’écran', {}, { brouillonPresent: true }],
    ['une autre réponse', {}, { messages: [humain('x'), reponse(ATTENTE, 't2')] }]
  ])('se tait si entre-temps : %s', async (_cas, over, rendu) => {
    const { ctx, existe } = programmer(over, rendu)
    await vi.advanceTimersByTimeAsync(MIN)
    expect(existe).not.toHaveBeenCalled()
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.autoProgrammeesRef.current.size).toBe(0)
  })

  it('le fil passé en arrière-plan se relit en mémoire, son brouillon affiché ne compte pas', async () => {
    const { ctx } = programmer(
      { liveMessagesRef: { current: new Map([['conv-1', fil(ATTENTE)]]) } },
      { activeId: 'conv-2', messages: [], brouillonPresent: true }
    )
    await vi.advanceTimersByTimeAsync(MIN)
    expect(ctx.send).toHaveBeenCalledOnce()
    const perdu = programmer({}, { activeId: 'conv-2', messages: [] }).ctx
    await vi.advanceTimersByTimeAsync(MIN)
    expect(perdu.send).not.toHaveBeenCalled()
  })

  it('la dernière attente permise sonne encore : elle n’est pas comptée deux fois', async () => {
    const { ctx } = programmer({
      autoDiffereesRef: { current: new Map([['conv-1', MAX_RELANCES_DIFFEREES - 1]]) }
    })
    await vi.advanceTimersByTimeAsync(MIN)
    expect(ctx.send).toHaveBeenCalledOnce()
  })

  it('le quota atteint pendant l’attente arrête la chaîne au lieu d’envoyer', async () => {
    const { ctx } = programmer({
      gardeChaine: () => ({ quotaHebdoPct: 100, toursAutoDAffilee: 0 }) as never
    })
    await vi.advanceTimersByTimeAsync(MIN)
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.desarmerAuto).toHaveBeenCalledWith('conv-1')
  })
})

describe('arrêter la chaîne d’un fil', () => {
  const arreter = (raison: string): { ctx: BoucleAutoCtx; arrets: Record<string, string> } => {
    const arrets = etat<Record<string, string>>({ 'conv-9': 'ancien' })
    const ctx = contexte({
      autoEssaisRef: { current: new Map([['conv-1', 2]]) },
      autoSuiviesRef: { current: new Set(['conv-1']) },
      setArretsAuto: arrets.poser as never
    })
    arreterPourCeFil(ctx, 'conv-1', { action: 'arreter', raison, message: 'Stop' } as never)
    return { ctx, arrets: arrets.valeur }
  }

  it('oublie ses compteurs, l’éteint et garde le motif à côté des autres', () => {
    const { ctx, arrets } = arreter('suite-differee')
    expect(ctx.autoEssaisRef.current.size).toBe(0)
    expect(ctx.autoSuiviesRef.current.size).toBe(0)
    expect(ctx.desarmerAuto).toHaveBeenCalledWith('conv-1')
    expect(arrets).toEqual({ 'conv-9': 'ancien', 'conv-1': 'Stop' })
    expect(window.localStorage.length).toBe(0)
  })

  it.each(['quota-hebdo', 'tours-auto-max'])('%s survit au redémarrage', (raison) => {
    arreter(raison)
    expect(JSON.stringify({ ...window.localStorage })).toContain('Stop')
  })
})

describe('le relevé du quota', () => {
  const quota = (usedPercent: number): unknown => ({
    models: [{ provider: 'claude', windows: [{ id: 'seven-day', usedPercent }] }]
  })

  it('se fait à l’ouverture puis chaque minute, et s’arrête avec la vue', async () => {
    const modelQuotas = vi.fn(async () => quota(42))
    poserPont({ modelQuotas })
    const ctx = contexte({ quotaHebdoRef: { current: null } })
    const { demonter } = lancer(ctx)
    await suites()
    expect(ctx.quotaHebdoRef.current).toBe(42)
    expect(ctx.setQuotaHebdoConnu).toHaveBeenCalledWith(true)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(modelQuotas).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(modelQuotas).toHaveBeenCalledTimes(2)
    demonter()
    await vi.advanceTimersByTimeAsync(5 * MIN)
    expect(modelQuotas).toHaveBeenCalledTimes(2)
  })

  it('en échec ou vide, garde la dernière valeur connue', async () => {
    const reponses = [Promise.reject(new Error('hors ligne')), Promise.resolve({ models: [] })]
    poserPont({ modelQuotas: () => reponses.shift() ?? Promise.resolve(null) })
    const ctx = contexte({ quotaHebdoRef: { current: 12 } })
    const { demonter } = lancer(ctx)
    await vi.advanceTimersByTimeAsync(2 * MIN)
    expect(ctx.quotaHebdoRef.current).toBe(12)
    expect(ctx.setQuotaHebdoConnu).not.toHaveBeenCalled()
    demonter()
  })

  it('arrivé après la fermeture, n’écrit plus rien', async () => {
    poserPont({ modelQuotas: async () => quota(42) })
    const ctx = contexte({ quotaHebdoRef: { current: null } })
    lancer(ctx).demonter()
    await suites()
    expect(ctx.quotaHebdoRef.current).toBeNull()
  })
})

describe('le bouton ∞', () => {
  const basculer = (arme: boolean, cible: string | null): Ctx => {
    const ctx = contexte({
      autoArmePour: () => arme,
      autoAllumageManuelRef: { current: arme },
      autoEssaisRef: { current: new Map([['conv-1', 3]]) },
      autoEtatsRef: { current: new Map([['conv-1', { tour: 't', prompt: 'p' }]]) },
      autoFilAmorceRef: { current: 'conv-1' },
      autoSuiviesRef: { current: new Set(['conv-1']) }
    })
    basculerModeAutoPour(ctx as never, cible)
    return ctx
  }

  it('sans fil, garde l’intention pour le prochain', () => {
    const ctx = basculer(false, null) as unknown as { setAutoNouveauFil: ReturnType<typeof vi.fn> }
    expect(ctx.setAutoNouveauFil.mock.calls[0][0](false)).toBe(true)
    expect((ctx as unknown as Ctx).autoFilAmorceRef.current).toBe('conv-1')
  })

  it('l’allumer repart de zéro et envoie le tour qu’on a sous les yeux', () => {
    const ctx = basculer(false, 'conv-1') as Ctx & {
      effacerArretAuto: unknown
      setAutoConvs: ReturnType<typeof vi.fn>
    }
    expect(ctx.autoEtatsRef.current.size).toBe(0)
    expect(ctx.autoSuiviesRef.current.size).toBe(0)
    expect(ctx.autoEssaisRef.current.size).toBe(0)
    expect(ctx.autoFilAmorceRef.current).toBeNull()
    expect(ctx.autoAllumageManuelRef.current).toBe(true)
    expect(ctx.effacerArretAuto).toHaveBeenCalledWith('conv-1')
    expect([...ctx.setAutoConvs.mock.calls[0][0](new Set(['conv-8']))]).toEqual([
      'conv-8',
      'conv-1'
    ])
    expect(ctx.desarmerAuto).not.toHaveBeenCalled()
  })

  it('l’éteindre désarme ce fil et oublie l’allumage', () => {
    const ctx = basculer(true, 'conv-1') as Ctx & { setAutoConvs: unknown }
    expect(ctx.desarmerAuto).toHaveBeenCalledWith('conv-1')
    expect(ctx.autoAllumageManuelRef.current).toBe(false)
    expect(ctx.autoSuiviesRef.current.size).toBe(0)
    expect(ctx.autoEssaisRef.current.size).toBe(0)
    expect(ctx.setAutoConvs).not.toHaveBeenCalled()
  })
})
