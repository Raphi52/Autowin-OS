import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BRAIN_QUERY_MAX_CHARS,
  BRAIN_RESULT_CAP,
  buildBrainOutcome,
  capBrainResult,
  decideBrainQuery
} from './brain-query-command'
import { AppCommandBus } from './commands'
import { retrieveBrainContext } from '../brain/brain-retrieval'

// Aucun test ne part sur le réseau : seul l'appel au serveur est remplacé.
vi.mock('../brain/brain-retrieval', async (importer) => ({
  ...(await importer<typeof import('../brain/brain-retrieval')>()),
  retrieveBrainContext: vi.fn()
}))

describe('decideBrainQuery — bornage de la question', () => {
  it('accepte et normalise une question utilisable', () => {
    expect(decideBrainQuery('  Quelle   décision   sur le RAG ?  ')).toEqual({
      allowed: true,
      query: 'Quelle décision sur le RAG ?'
    })
  })

  it('refuse une question vide ou non textuelle', () => {
    for (const bad of ['', '   ', '\n\t', undefined, null, 42, {}]) {
      expect(decideBrainQuery(bad).allowed).toBe(false)
    }
  })

  it('TRONQUE une question demesuree au lieu de la refuser', () => {
    const decision = decideBrainQuery('x'.repeat(5_000))
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.query.length).toBe(BRAIN_QUERY_MAX_CHARS)
  })

  it('compte les points de code Unicode sans couper une paire surrogate', () => {
    const boundary = decideBrainQuery(`${'x'.repeat(BRAIN_QUERY_MAX_CHARS - 1)}😀suite`)
    expect(boundary).toEqual({
      allowed: true,
      query: `${'x'.repeat(BRAIN_QUERY_MAX_CHARS - 1)}😀`
    })

    const emojis = '😀'.repeat(BRAIN_QUERY_MAX_CHARS)
    expect(decideBrainQuery(emojis)).toEqual({ allowed: true, query: emojis })
  })
})

describe('capBrainResult — le savoir n’inonde pas le tour', () => {
  it('laisse passer un résultat court', () => {
    expect(capBrainResult('  décision X actée  ')).toBe('décision X actée')
  })

  it('respecte le plafond, marqueur COMPRIS', () => {
    const capped = capBrainResult('y'.repeat(BRAIN_RESULT_CAP * 2))
    expect(capped.length).toBeLessThanOrEqual(BRAIN_RESULT_CAP)
    expect(capped).toContain('tronqué')
  })

  it('garde le DÉBUT (le retriever classe par pertinence)', () => {
    const capped = capBrainResult(`LE_PLUS_PERTINENT${'z'.repeat(BRAIN_RESULT_CAP * 2)}`)
    expect(capped.startsWith('LE_PLUS_PERTINENT')).toBe(true)
  })

  it('ne produit jamais de surrogate isolé au plafond du savoir', () => {
    const capped = capBrainResult(`${'x'.repeat(BRAIN_RESULT_CAP - 1)}😀suite`)
    expect([...capped]).toHaveLength(BRAIN_RESULT_CAP)
    expect(capped).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u
    )
    const exact = '😀'.repeat(BRAIN_RESULT_CAP)
    expect(capBrainResult(exact)).toBe(exact)
  })
})

describe('buildBrainOutcome — distingue « rien trouvé » d’une panne', () => {
  it('rend le savoir quand il y en a', () => {
    const outcome = buildBrainOutcome('ma question', 'la connaissance curée')
    expect(outcome).toMatchObject({ found: true, knowledge: 'la connaissance curée' })
    expect(outcome.note).toBeUndefined()
  })

  it('quand rien ne revient, INTERDIT de conclure au négatif', () => {
    // Le Brain absent et le Brain qui ne sait rien rendent la meme chose (''). L'agent ne doit pas
    // transformer ce silence en « la reponse est non » — d'ou la note explicite.
    const outcome = buildBrainOutcome('ma question', '')
    expect(outcome.found).toBe(false)
    expect(outcome.note).toContain('ne pas conclure')
    expect(outcome.note).toContain('indisponible')
  })

  it('rend le savoir de l’agent ENTIER — plus de coupe au-delà de l’ancienne borne', () => {
    const liste = `${'w'.repeat(BRAIN_RESULT_CAP * 3)}DERNIERE-CANDIDATE`
    const outcome = buildBrainOutcome('q', liste)
    expect(outcome.knowledge).toBe(liste)
  })
})

describe('buildBrainOutcome status', () => {
  it('distingue absence de resultat, panne et reponse invalide', () => {
    expect(buildBrainOutcome('q', '', 'empty').note).toContain('aucun savoir')
    expect(buildBrainOutcome('q', '', 'unavailable').note).toContain('indisponible')
    expect(buildBrainOutcome('q', '', 'invalid').note).toContain('integrite')
  })

  /*
   * 2026-10-19, tour 8ce6230c-374c-4de3-9429-583a648e286c : « identite ou integrite
   * invalide » ne disait pas que le serveur sur le port n'avait pas le jeton d'Autowin. L'agent a
   * reecrit ses faits avant de regarder le serveur. La cause connue du code doit etre dite.
   */
  it('nomme un autre serveur Brain quand le défi est signé avec un autre jeton', () => {
    const outcome = buildBrainOutcome('q', '', 'invalid', 'foreign-signature')
    expect(outcome.status).toBe('invalid')
    expect(outcome.unavailableReason).toBe('foreign-signature')
    expect(outcome.note).toMatch(/autre jeton/u)
    expect(outcome.note).toMatch(/processus/u)
    expect(outcome.note).toMatch(/PANNE/u)
  })

  // 2026-10-22 : un 503 du serveur en revérification d'index est transitoire. La note
  // générique « diagnostique, répare » a déjà fait dépenser une session sur un serveur sain.
  it('un index en revérification est dit transitoire, sans ordre de réparer', () => {
    const outcome = buildBrainOutcome('q', '', 'unavailable', 'reindexing')
    expect(outcome.unavailableReason).toBe('reindexing')
    expect(outcome.note).toMatch(/TRANSITOIRE/u)
    expect(outcome.note).not.toMatch(/PANNE a reparer/u)
  })

  it('un délai dépassé reste une panne, nommée comme telle', () => {
    const outcome = buildBrainOutcome('q', '', 'unavailable', 'timeout')
    expect(outcome.note).toMatch(/delai/u)
    expect(outcome.note).toMatch(/PANNE/u)
  })

  it.each([' ', '\n\t', '\r\n'])(
    'normalise un contexte sans caractère utile annoncé found en empty (%j)',
    (context) => {
      expect(buildBrainOutcome('q', context, 'found')).toMatchObject({
        found: false,
        status: 'empty',
        knowledge: '',
        note: expect.stringContaining('aucun savoir')
      })
    }
  )
})

/** CABLAGE : une commande declaree mais jamais atteignable resterait du theatre. */
describe('cablage de brain_query', () => {
  const conversations = { get: () => undefined, list: () => [] }
  const bus = new AppCommandBus(
    { executionWorkspace: process.cwd(), conversations } as never,
    () => {}
  )
  beforeEach(() => {
    vi.mocked(retrieveBrainContext).mockReset().mockResolvedValue({ context: '', status: 'empty' })
  })

  it('est declaree au catalogue avec sa question, et annoncee en LECTURE SEULE', () => {
    const spec = bus.catalog().find((commande) => commande.name === 'brain_query')
    expect(Object.keys(spec?.args ?? {})).toContain('question')
    expect(spec?.annotations?.readOnlyHint).toBe(true)
  })

  it('pose au vrai retriever la question BORNEE, et dit quand rien ne revient', async () => {
    const question = `  Quelle   décision ? ${'x'.repeat(5_000)}`
    const rendu = await bus.exec('brain_query', { question })
    expect(retrieveBrainContext).toHaveBeenCalledOnce()
    const demandee = vi.mocked(retrieveBrainContext).mock.calls[0][0]
    expect(demandee).toMatch(/^Quelle décision \? x/)
    expect(demandee).toHaveLength(BRAIN_QUERY_MAX_CHARS)
    expect(rendu.data).toMatchObject({ found: false, status: 'empty' })
    expect(rendu.data).toMatchObject({ note: expect.stringContaining('aucun savoir') })
  })

  it('un refus n’appelle PAS le Brain', async () => {
    const rendu = await bus.exec('brain_query', { question: '   ' })
    expect(rendu.data).toMatchObject({ allowed: false, status: 'not-requested' })
    expect(retrieveBrainContext).not.toHaveBeenCalled()
  })
})
