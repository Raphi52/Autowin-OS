import { describe, expect, it, vi } from 'vitest'
import { sortieConfirmee, type QuestionDeSortie } from './quitter-pendant-integration'

const MIN = 60_000
const titres: Record<string, string> = { 'conv-1': 'Refaire la liste' }
const titreDuFil = (id: string): string | undefined => titres[id]

describe('quitter pendant une intégration', () => {
  it('rien en cours : la sortie se fait sans question', async () => {
    const demander = vi.fn(async () => 0)
    expect(await sortieConfirmee({ integrations: [], titreDuFil, demander })).toBe(true)
    expect(demander).not.toHaveBeenCalled()
  })

  it('un travail en cours : la question nomme le fil et sa durée, et « Laisser finir » garde l’app', async () => {
    let question: QuestionDeSortie | undefined
    const demander = vi.fn(async (posee: QuestionDeSortie) => {
      question = posee
      return 0
    })
    const integrations = [{ conversationId: 'conv-1', depuis: 0, avant: 0 }]
    const reponse = await sortieConfirmee({
      integrations,
      titreDuFil,
      demander,
      maintenant: 5 * MIN
    })
    expect(reponse).toBe(false)
    expect(question?.detail).toContain('Refaire la liste (depuis 5 min)')
    expect(question?.buttons[0]).toBe('Laisser finir')
  })

  it('« Quitter quand même » quitte', async () => {
    const integrations = [{ conversationId: 'conv-1', depuis: 0, avant: 0 }]
    expect(await sortieConfirmee({ integrations, titreDuFil, demander: async () => 1 })).toBe(true)
  })

  it('au-delà de trois, les autres sont comptés', async () => {
    const demander = vi.fn(async (_question: QuestionDeSortie) => 0)
    const integrations = [1, 2, 3, 4, 5].map((n) => ({
      conversationId: `conv-${n}`,
      depuis: 0,
      avant: n - 1
    }))
    await sortieConfirmee({ integrations, titreDuFil, demander, maintenant: 0 })
    const { message, detail } = demander.mock.calls[0][0]
    expect(message).toContain('5 travaux')
    expect(detail).toContain('et 2 de plus')
    expect(detail).not.toContain('conv-4')
  })

  it('une question impossible à poser ne retient pas la sortie', async () => {
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const integrations = [{ conversationId: 'conv-1', depuis: 0, avant: 0 }]
    const demander = async (): Promise<number> => {
      throw new Error('aucun écran')
    }
    expect(await sortieConfirmee({ integrations, titreDuFil, demander })).toBe(true)
    silence.mockRestore()
  })
})
