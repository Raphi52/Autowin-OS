import { describe, expect, it } from 'vitest'
import { travailGardeDuFil } from '../../shared/plan-de-lots-travail-garde'
import type { WorktreeAgentActivity } from '../../shared/worktree-activity-model'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/** Le vrai coordinateur, un seul lot, et l'activité des runs qu'un premier essai a laissée. */
async function banc(travailGarde?: DepsPlans['travailGarde']) {
  const envois: { fil: string; prompt: string }[] = []
  const coord = new CoordinateurDesPlans({
    creerFil: () => 'conv-lot',
    lancer: async (fil, prompt) => {
      envois.push({ fil, prompt })
      return { ok: true, turnId: `tour-${envois.length}` }
    },
    tourActif: () => false,
    existe: () => true,
    ecrire: () => undefined,
    // Sans lui, le plan du test d'avant serait relu sur le disque et jugé « déjà déposé ».
    stockage: { lire: () => '', ecrire: () => undefined },
    travailGarde
  })
  const lots = [
    { titre: 'Échanges', demande: '/build termine les échanges', critere: 'le banc des échanges rend le code 0' },
    { titre: 'Bilan', demande: '/build écris le bilan', critere: 'le fichier du bilan existe et se lit', apres: [1] }
  ]
  await coord.outil('conv-chef', { action: 'deposer', plan: { titre: 'Échanges', lots } })
  return { coord, envois }
}

describe('relance d’un lot dont le premier essai n’est pas entré', () => {
  const activites: WorktreeAgentActivity[] = []
  const conflit: WorktreeAgentActivity = {
    agentId: 'run-a-1',
    agentName: 'Agent',
    state: 'conflict',
    files: [],
    startedAtMs: 1,
    conversationId: 'conv-lot',
    worktreePath: 'D:/copies/run-a-1',
    worktreeAvailable: true,
    publication: 'blocked',
    conflictFile: 'Serveur/ModuleEchanges.cs'
  }

  it('la demande relancée nomme la copie et le conflit ; la première n’en dit rien', async () => {
    activites.length = 0
    const { coord, envois } = await banc((fil) => travailGardeDuFil(activites, fil))
    expect(envois[0].prompt).not.toContain('NE REPARS PAS DE ZÉRO')
    activites.push(conflit)
    await coord.surFinDeTour('conv-lot', { ok: false, erreur: 'conflit' })
    await coord.outil('conv-chef', { action: 'relancer', lot: 1 })
    const relance = envois.filter((e) => e.fil === 'conv-lot').at(-1)!.prompt
    expect(relance).toContain('/build termine les échanges')
    expect(relance).toContain('NE REPARS PAS DE ZÉRO')
    expect(relance).toContain('D:/copies/run-a-1')
    expect(relance).toContain('Serveur/ModuleEchanges.cs')
  })

  it('une adresse illisible ne retient pas le lancement', async () => {
    const { envois } = await banc(() => {
      throw new Error('activité illisible')
    })
    expect(envois).toHaveLength(1)
  })
})
