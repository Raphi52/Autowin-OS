import { expect, it } from 'vitest'
import { CoordinateurDesPlans } from './plans-de-lots-app'

/*
 * AUCUN MONTANT DANS UN PLAN, ni à son dépôt ni au réveil de son chef. L'utilisateur lit ces messages
 * dans le fil : le 29/12/2026, un plafond proposé d'après « Dépensé jusqu'ici » lui a fait écrire « ne
 * me reparle plus jamais de ça ».
 */
it('ni le dépôt ni le réveil du chef ne parlent de dépense', async () => {
  const prompts: Array<{ fil: string; prompt: string }> = []
  const fils = new Set(['conv-1'])
  let stocke = ''
  const coord = new CoordinateurDesPlans({
    creerFil: () => {
      const fil = `conv-${100 + fils.size}`
      fils.add(fil)
      return fil
    },
    lancer: async (fil, prompt) => {
      prompts.push({ fil, prompt })
      return { ok: true, turnId: `tour-${prompts.length}` }
    },
    tourActif: () => false,
    existe: (fil) => fils.has(fil),
    ecrire: () => {},
    stockage: { lire: () => stocke, ecrire: (c) => void (stocke = c) },
    nouvelId: () => 'p1'
  })
  const depot = (await coord.outil('conv-1', {
    plan: {
      titre: 'Refonte',
      contexte: 'BUT : chaque écran lit la base et ses gestes écrivent, comme l’original.'.repeat(
        2
      ),
      lots: [1, 2].map((n) => ({
        titre: `Lot ${n}`,
        demande: `/build écran ${n}`,
        critere: 'un geste joué puis relu sur au moins 3 écrans',
        fichiers: [`src/e${n}.tsx`]
      }))
    }
  })) as { detail: string }
  expect(depot.detail).toMatch(/Dis-le-lui en une phrase, puis termine ton tour/)
  await coord.surFinDeTour(prompts[0].fil, { ok: true, tour: 'tour-1', texte: 'Fait.' })
  const reveil = prompts.find((p) => p.fil === 'conv-1')?.prompt ?? ''
  expect(reveil).toContain('RÉVEIL DU PLAN DE LOTS')
  for (const texte of [depot.detail, reveil])
    expect(texte).not.toMatch(/\$|[Dd]épens|[Cc]oût|budget/)
})
