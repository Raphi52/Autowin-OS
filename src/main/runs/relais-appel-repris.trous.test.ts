import { describe, expect, it } from 'vitest'
import { LignesDuFluxClaude } from './relais-appel-repris'

/** Le CLI n'écrit pas toujours la description ni le résumé d'une tâche de fond. */
describe('LignesDuFluxClaude — tâche de fond sans tous ses champs', () => {
  const lire = (evenement: object): string[] => {
    const lecteur = new LignesDuFluxClaude(
      () => [],
      () => 1_000
    )
    const ligne = JSON.stringify({ type: 'system', task_id: 'b1', ...evenement })
    return lecteur.recevoir(ligne, true).map(({ text }) => text)
  }

  it.each([
    [{ subtype: 'task_started' }, 'tache de fond en cours'],
    [{ subtype: 'task_started', description: 'Capture' }, 'tache de fond en cours - Capture'],
    [{ subtype: 'task_notification', status: 'completed' }, 'tache de fond terminee'],
    [{ subtype: 'task_notification' }, 'tache de fond terminee'],
    [
      { subtype: 'task_notification', status: 'failed', summary: 'Capture' },
      'tache de fond en echec - Capture'
    ]
  ])('%j → « %s »', (evenement, attendu) => {
    expect(lire(evenement)).toEqual([attendu])
  })

  it('un gros chantier ne laisse aucune ligne, ni au départ ni à la fin', () => {
    const lecteur = new LignesDuFluxClaude(
      () => [],
      () => 1_000
    )
    const recevoir = (evenement: object): unknown[] =>
      lecteur.recevoir(JSON.stringify({ type: 'system', task_id: 'c1', ...evenement }), true)
    expect(recevoir({ subtype: 'task_started', task_type: 'local_workflow' })).toEqual([])
    expect(recevoir({ subtype: 'task_notification', status: 'completed' })).toEqual([])
  })
})
