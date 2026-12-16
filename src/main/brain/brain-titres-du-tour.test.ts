import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROMPT_NOUVELLE_CIBLE } from '../../renderer/src/components/chat-auto-mode'
import { creerPlan, promptDeReveil } from '../../shared/plan-de-lots'
import {
  ENTETE_REPRISE_AUTOMATIQUE,
  estUneRepriseAutomatique
} from '../chat/relance-taches-de-fond'
import type { BrainTrace } from '../activity/brain-trace-spool'
import type {
  BrainNavigationCandidate,
  BrainRetrievalOptions,
  BrainRetrievalResult
} from './brain-retrieval'
import {
  DEBUTS_SANS_SUJET_PROPRE,
  EN_TETE_TITRES,
  POINT_TITRES_DU_TOUR,
  TITRES_DELAI_MS,
  createBrainTitresDuTour,
  notesServiesParTrace,
  rendreTitres,
  selectionnerTitres
} from './brain-titres-du-tour'

function candidat(rank: number, denseCos: number, retained = true): BrainNavigationCandidate {
  return {
    rank,
    path: `knowledge/lessons/note-${rank}.md`,
    type: 'lesson',
    denseCos,
    retained,
    title: `Note ${rank}`
  }
}

function resultat(candidates: BrainNavigationCandidate[]): BrainRetrievalResult {
  return {
    context: 'liste',
    status: 'found',
    navigation: { query: 'q', minDense: 0.25, candidates }
  }
}

const QUESTION = 'pourquoi le watchdog Teams ne répond pas aux messages'

describe('selectionnerTitres — seules les notes PROCHES passent', () => {
  it('garde rang ≤ 3 ET score ≥ 0,40, retenues, 3 au plus, dans l’ordre du rang', () => {
    const titres = selectionnerTitres(
      resultat([
        candidat(3, 0.55),
        candidat(1, 0.62),
        candidat(2, 0.39), // score trop bas
        candidat(4, 0.9), // rang trop loin : c'est lui qui écarte le hors-sujet mesuré
        candidat(5, 0.7)
      ])
    )
    expect(titres.map((t) => t.path)).toEqual([
      'knowledge/lessons/note-1.md',
      'knowledge/lessons/note-3.md'
    ])
  })

  it('écarte une note non retenue par le serveur, même proche', () => {
    expect(selectionnerTitres(resultat([candidat(1, 0.8, false)]))).toEqual([])
  })

  it('écarte une note déjà montrée dans le fil', () => {
    const titres = selectionnerTitres(
      resultat([candidat(1, 0.8), candidat(2, 0.8)]),
      new Set(['knowledge/lessons/note-1.md'])
    )
    expect(titres.map((t) => t.path)).toEqual(['knowledge/lessons/note-2.md'])
  })

  it('un résultat sans navigation (panne, serveur ancien) ne donne rien', () => {
    expect(selectionnerTitres({ context: '', status: 'unavailable' })).toEqual([])
  })
})

describe('rendreTitres — le bloc le plus court possible', () => {
  it('rien à montrer = zéro caractère, pas même l’en-tête', () => {
    expect(rendreTitres([])).toBe('')
  })

  it('le chemin seul, sans titre ni contenu', () => {
    const bloc = rendreTitres([{ path: 'knowledge/lessons/a.md', title: 'Un titre long' }])
    expect(bloc).toBe(`${EN_TETE_TITRES}\n- knowledge/lessons/a.md`)
    expect(bloc).not.toContain('Un titre long')
  })
})

describe('createBrainTitresDuTour — le branchement du tour de chat', () => {
  beforeEach(() => {
    vi.stubEnv('AUTOWIN_BRAIN_CORPUS', '*')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  function monter(reponse: () => Promise<BrainRetrievalResult>) {
    const appels: { query: string; options: BrainRetrievalOptions }[] = []
    const traces: BrainTrace[] = []
    const titres = createBrainTitresDuTour({
      retrieve: async (query, options) => {
        appels.push({ query, options })
        return reponse()
      },
      onBrainTrace: (trace) => traces.push(trace)
    })
    return { titres, appels, traces }
  }

  it('une relance sans sujet (« ok vas-y ») n’interroge pas le Brain et ne coûte rien', async () => {
    const { titres, appels, traces } = monter(async () => resultat([candidat(1, 0.9)]))
    expect(await titres('ok vas-y', { conversationId: 'conv-1' })).toBe('')
    expect(appels).toHaveLength(0)
    expect(traces).toHaveLength(0)
  })

  it('interroge en mode liste avec un délai borné, et rend le bloc des notes proches', async () => {
    const { titres, appels } = monter(async () => resultat([candidat(1, 0.62), candidat(2, 0.3)]))
    const bloc = await titres(QUESTION, { conversationId: 'conv-1', turnId: 't-1' })
    expect(appels).toHaveLength(1)
    expect(appels[0].options).toMatchObject({ mode: 'candidates', timeoutMs: TITRES_DELAI_MS })
    expect(bloc).toBe(`${EN_TETE_TITRES}\n- knowledge/lessons/note-1.md`)
  })

  it('ne relisse pas au tour suivant une note déjà montrée dans le MÊME fil', async () => {
    const { titres } = monter(async () => resultat([candidat(1, 0.62)]))
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).not.toBe('')
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe('')
    // Un autre fil ne l'a jamais vue : elle lui est montrée.
    expect(await titres(QUESTION, { conversationId: 'conv-2' })).not.toBe('')
  })

  it('laisse une trace rattachée à son point de registre, avec le poids réellement injecté', async () => {
    const { titres, traces } = monter(async () => resultat([candidat(1, 0.62)]))
    const bloc = await titres(QUESTION, { conversationId: 'conv-1', turnId: 't-1' })
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({
      kind: 'pousse',
      point: POINT_TITRES_DU_TOUR,
      conversationId: 'conv-1',
      turnId: 't-1',
      found: true,
      injectedChars: bloc.length
    })
  })

  it('une panne du Brain ne casse pas le tour : bloc vide, trace « indisponible »', async () => {
    const { titres, traces } = monter(async () => {
      throw new Error('ECONNREFUSED')
    })
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe('')
    expect(traces[0]).toMatchObject({ found: false, status: 'unavailable', injectedChars: 0 })
  })

  // 2026-10-22 : la trace ne disait que « unavailable ». Départager un délai dépassé
  // d'un refus du serveur a demandé de recouper chaque trace avec l'heure de début de son tour.
  it('une indisponibilité trace son motif exact et la durée de l’appel', async () => {
    const { titres, traces } = monter(async () => ({
      context: '',
      status: 'unavailable',
      unavailableReason: 'reindexing'
    }))
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe('')
    expect(traces[0]).toMatchObject({ status: 'unavailable', unavailableReason: 'reindexing' })
    expect(typeof traces[0].durationMs).toBe('number')
    expect(traces[0].durationMs).toBeGreaterThanOrEqual(0)
  })

  it('une réussite trace sa durée, sans motif d’indisponibilité', async () => {
    const { titres, traces } = monter(async () => resultat([candidat(1, 0.62)]))
    await titres(QUESTION, { conversationId: 'conv-1' })
    expect(typeof traces[0].durationMs).toBe('number')
    expect(traces[0]).not.toHaveProperty('unavailableReason')
  })

  it('un dossier sans corpus Brain autorisé n’interroge rien (même fermeture que brain_query)', async () => {
    vi.stubEnv('AUTOWIN_BRAIN_CORPUS', ',')
    const { titres, appels } = monter(async () => resultat([candidat(1, 0.9)]))
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe('')
    expect(appels).toHaveLength(0)
  })
})

/**
 * BRAIN PERSO DANS LES NOTES PROCHES (2026-10-28, demande utilisateur : « cherche aussi
 * dans le Brain perso et montre ses notes avec le préfixe perso: »).
 */
describe('createBrainTitresDuTour — Brain perso', () => {
  const ENV_PERSO: NodeJS.ProcessEnv = {
    AUTOWIN_BRAIN_ROOT: 'D:/MonBrain',
    AUTOWIN_BRAIN_ORIGIN: 'http://127.0.0.1:8775'
  }
  const persoNote = (rank: number, denseCos: number): BrainNavigationCandidate => ({
    ...candidat(rank, denseCos),
    path: `knowledge/domain/perso-${rank}.md`
  })
  beforeEach(() => {
    vi.stubEnv('AUTOWIN_BRAIN_CORPUS', '*')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  function monter(
    equipe: () => Promise<BrainRetrievalResult>,
    perso: () => Promise<BrainRetrievalResult>,
    // `null` = aucun Brain perso réglé (`undefined` reprendrait la valeur par défaut).
    envPerso: NodeJS.ProcessEnv | null = ENV_PERSO
  ) {
    const appels: BrainRetrievalOptions[] = []
    const traces: BrainTrace[] = []
    const injoignable = vi.fn()
    const titres = createBrainTitresDuTour({
      retrieve: async (_query, options) => {
        appels.push(options)
        return options.env === ENV_PERSO ? perso() : equipe()
      },
      onBrainTrace: (trace) => traces.push(trace),
      brainPerso: () => envPerso ?? undefined,
      persoInjoignable: injoignable
    })
    return { titres, appels, traces, injoignable }
  }

  it('les deux Brains : notes d’équipe puis notes perso préfixées perso:, sous le même en-tête', async () => {
    const { titres, appels } = monter(
      async () => resultat([candidat(1, 0.62)]),
      async () => resultat([persoNote(1, 0.7), persoNote(2, 0.2)])
    )
    const bloc = await titres(QUESTION, { conversationId: 'conv-1' })
    expect(bloc).toBe(
      `${EN_TETE_TITRES}\n- knowledge/lessons/note-1.md\n- perso:knowledge/domain/perso-1.md`
    )
    // Le perso est interrogé sans filtre de projet, avec le même délai que l'équipe.
    const appelPerso = appels.find((o) => o.env === ENV_PERSO)
    expect(appelPerso).toMatchObject({ mode: 'candidates', timeoutMs: TITRES_DELAI_MS })
    expect(appelPerso).not.toHaveProperty('corpus')
  })

  it('les deux recherches partent EN MÊME TEMPS : le tour n’attend pas l’une puis l’autre', async () => {
    let enCours = 0
    let maxSimultanees = 0
    const lente = async (r: BrainRetrievalResult): Promise<BrainRetrievalResult> => {
      enCours += 1
      maxSimultanees = Math.max(maxSimultanees, enCours)
      await new Promise((ok) => setTimeout(ok, 20)) // sleep-ok: simule la latence du serveur
      enCours -= 1
      return r
    }
    const { titres } = monter(
      () => lente(resultat([candidat(1, 0.62)])),
      () => lente(resultat([persoNote(1, 0.7)]))
    )
    await titres(QUESTION, { conversationId: 'conv-1' })
    expect(maxSimultanees).toBe(2)
  })

  it('une note perso déjà montrée dans le fil n’est pas relistée', async () => {
    const { titres } = monter(
      async () => resultat([]),
      async () => resultat([persoNote(1, 0.7)])
    )
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toContain('perso:')
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe('')
  })

  it('une note perso dans inbox/ (pas encore promue) n’est jamais servie', async () => {
    const { titres } = monter(
      async () => resultat([]),
      async () => resultat([{ ...persoNote(1, 0.9), path: 'inbox/20261028-fait.md' }])
    )
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe('')
  })

  it('seul le perso a une note proche : le bloc la montre et la trace dit « found »', async () => {
    const { titres, traces } = monter(
      async () => resultat([candidat(1, 0.2)]),
      async () => resultat([persoNote(1, 0.7)])
    )
    const bloc = await titres(QUESTION, { conversationId: 'conv-1', turnId: 't-1' })
    expect(bloc).toBe(`${EN_TETE_TITRES}\n- perso:knowledge/domain/perso-1.md`)
    expect(traces[0]).toMatchObject({ found: true, status: 'found', injectedChars: bloc.length })
  })

  it('dossier sans corpus d’équipe : l’équipe n’est pas interrogée, le perso l’est', async () => {
    vi.stubEnv('AUTOWIN_BRAIN_CORPUS', ',')
    const { titres, appels } = monter(
      async () => resultat([candidat(1, 0.9)]),
      async () => resultat([persoNote(1, 0.7)])
    )
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe(
      `${EN_TETE_TITRES}\n- perso:knowledge/domain/perso-1.md`
    )
    expect(appels).toHaveLength(1)
    expect(appels[0].env).toBe(ENV_PERSO)
  })

  it('serveur perso éteint : les notes d’équipe passent quand même, et l’app tente de le démarrer', async () => {
    const { titres, injoignable } = monter(
      async () => resultat([candidat(1, 0.62)]),
      async () => {
        throw new TypeError('fetch failed')
      }
    )
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).toBe(
      `${EN_TETE_TITRES}\n- knowledge/lessons/note-1.md`
    )
    expect(injoignable).toHaveBeenCalledOnce()
  })

  it('sans Brain perso réglé : une seule recherche, comme avant', async () => {
    const { titres, appels } = monter(
      async () => resultat([candidat(1, 0.62)]),
      async () => resultat([persoNote(1, 0.7)]),
      null
    )
    expect(await titres(QUESTION, { conversationId: 'conv-1' })).not.toContain('perso:')
    expect(appels).toHaveLength(1)
  })
})

// 2026-10-30 : messages de l'app sans sujet propre, et mémoire qui survit au redémarrage.
describe('notes proches — bruit mesuré le 30/10', () => {
  beforeEach(() => {
    vi.stubEnv('AUTOWIN_BRAIN_CORPUS', '*')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  function monter(relireTraces?: () => readonly BrainTrace[]) {
    const appels: string[] = []
    const traces: BrainTrace[] = []
    const titres = createBrainTitresDuTour({
      retrieve: async (query) => {
        appels.push(query)
        return resultat([candidat(1, 0.62)])
      },
      onBrainTrace: (trace) => traces.push(trace),
      ...(relireTraces ? { relireTraces } : {})
    })
    return { titres, appels, traces }
  }

  it('les en-têtes copiés sont ceux de leurs producteurs réels', () => {
    expect(DEBUTS_SANS_SUJET_PROPRE[0]).toBe(ENTETE_REPRISE_AUTOMATIQUE)
    const plan = creerPlan(
      { titre: 'Refonte', lots: [], parallele: 1, plafondTours: 2 },
      { id: 'plan-1', chef: 'chef', maintenant: 0 }
    )
    const reveil = promptDeReveil(plan, [])
    expect(reveil).toMatch(/^RÉVEIL DU PLAN DE LOTS « Refonte »/)
    expect(reveil.startsWith(DEBUTS_SANS_SUJET_PROPRE[1])).toBe(true)
    const debut = `${DEBUTS_SANS_SUJET_PROPRE[2]} : propose-moi`
    expect(PROMPT_NOUVELLE_CIBLE.slice(0, debut.length)).toBe(debut)
  })

  it('un message composé par l’app n’interroge pas le Brain ; un lot, si', async () => {
    const { titres, appels } = monter()
    const reprise = `${ENTETE_REPRISE_AUTOMATIQUE} Ton tour précédent s’est terminé pendant une tâche de fond.`
    expect(estUneRepriseAutomatique(reprise)).toBe(true)
    expect(await titres(reprise, { conversationId: 'c' })).toBe('')
    expect(
      await titres('RÉVEIL DU PLAN DE LOTS « Refonte » (plan-1) — message de l’app', {
        conversationId: 'c'
      })
    ).toBe('')
    expect(appels).toHaveLength(0)
    const lot =
      'Lot 2 sur 4 du plan « Refonte », confié par le fil chef conv-9 (plan-1).\nCorrige le tri.'
    expect(await titres(lot, { conversationId: 'c' })).not.toBe('')
    expect(appels).toHaveLength(1)
  })

  it('la trace porte les chemins exacts servis', async () => {
    const { titres, traces } = monter()
    await titres(QUESTION, { conversationId: 'c', turnId: 't' })
    expect(traces[0].notes).toEqual(['knowledge/lessons/note-1.md'])
  })

  it('après redémarrage, une note déjà servie dans le fil (spool) n’est pas resservie', async () => {
    const ancienne = (conversationId: string, extra: Partial<BrainTrace>): BrainTrace => ({
      timestamp: '2026-10-29T10:00:00.000Z',
      conversationId,
      kind: 'pousse',
      point: POINT_TITRES_DU_TOUR,
      query: QUESTION,
      injectedChars: 60,
      ...extra
    })
    const { titres, appels } = monter(() => [
      ancienne('conv-notes', { notes: ['knowledge/lessons/note-1.md'] }),
      // Trace d'avant le champ `notes` : la sélection est rejouée sur sa navigation.
      ancienne('conv-nav', { navigation: resultat([candidat(1, 0.62)]).navigation }),
      // Un bloc vide n'a rien servi.
      ancienne('conv-vide', { injectedChars: 0, notes: ['knowledge/lessons/note-1.md'] })
    ])
    expect(await titres(QUESTION, { conversationId: 'conv-notes' })).toBe('')
    expect(await titres(QUESTION, { conversationId: 'conv-nav' })).toBe('')
    expect(await titres(QUESTION, { conversationId: 'conv-vide' })).not.toBe('')
    expect(appels).toHaveLength(3)
  })

  it('notesServiesParTrace ignore les autres points', () => {
    expect(
      notesServiesParTrace({
        timestamp: 't',
        conversationId: 'c',
        kind: 'lecture',
        point: 'command-brain-read',
        query: 'brain_read: x',
        injectedChars: 10,
        notes: ['x']
      })
    ).toEqual([])
  })
})
