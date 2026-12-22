import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FluxClaude } from './claude-evenements'

/**
 * LE JOURNAL DES CAPTURES NE SE LIT QUE POUR UNE IMAGE. Il dit si une image ouverte par `Read` vient d'un
 * bureau caché, et sa lecture bloque la fenêtre : elle partait à chaque fichier ouvert par un agent, même
 * un texte (8 s de fenêtre figée d'un coup, `gels.jsonl`, 2026-12-22).
 */
const estCapture = vi.hoisted(() => vi.fn((_chemin?: string) => true))
vi.mock('../bureau/captures-de-bureau-cache', () => ({
  estCaptureDeBureauCache: estCapture,
  capturesNoteesHorsFil: async () => new Set()
}))

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** Rejoue un `Read` de `chemin` qui rend `contenu`, et compte les fichiers publiés dans le fil. */
function lireUnFichier(chemin: string, contenu: unknown): number {
  let publies = 0
  const flux = new FluxClaude(
    { opts: {} as never, workflow: false, configDesEtapes: {} },
    {
      diffuser: (morceau) => {
        publies += (morceau as { artifacts?: unknown[] }).artifacts?.length ?? 0
      },
      tenirEnVie: () => undefined,
      armerFin: () => undefined,
      interrompre: () => undefined
    }
  )
  const appel = { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: chemin } }
  const retour = { type: 'tool_result', tool_use_id: 't1', content: contenu }
  flux.lire(`${JSON.stringify({ type: 'assistant', message: { content: [appel] } })}\n`)
  flux.lire(`${JSON.stringify({ type: 'user', message: { content: [retour] } })}\n`)
  return publies
}

describe('FluxClaude — captures de bureau caché', () => {
  beforeEach(() => estCapture.mockClear().mockReturnValue(true))
  const image = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]

  it('un fichier texte ouvert ne lit pas le journal des captures', () => {
    lireUnFichier('D:/x/notes.md', [{ type: 'text', text: 'bonjour' }])
    expect(estCapture).not.toHaveBeenCalled()
  })

  it('une capture de bureau caché reste hors du fil', () => {
    expect(lireUnFichier('D:/x/capture.png', image)).toBe(0)
    expect(estCapture).toHaveBeenCalledWith('D:/x/capture.png', undefined, undefined)
  })

  it('une autre image va dans le fil', () => {
    estCapture.mockReturnValue(false)
    expect(lireUnFichier('D:/x/photo.png', image)).toBe(1)
  })
})
