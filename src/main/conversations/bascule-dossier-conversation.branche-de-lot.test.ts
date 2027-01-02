import { describe, expect, it } from 'vitest'
import { preparerLeDossierDuTour } from './bascule-dossier-conversation'

/*
 * LE FIL D'UN LOT À BRANCHE N'OUVRE PAS DE COPIE DE FIL (conv-727) : son dossier est déjà sa copie
 * git, sur sa branche. Une copie de plus ferait entrer son travail dans cette branche en un commit
 * de l'app, à la place de ses commits à lui. Un autre dossier garde la règle d'avant.
 */

const BRANCHE = 'D:\\Outils\\Autowin-OS\\.autowin-data\\autowin-os\\branches-de-lots\\abcdef12-1'
const DEPOT = 'D:\\Projets\\un-depot'

async function issuePour(
  dossier: string,
  aLaDemande: boolean
): Promise<{ issue: string; ouvertures: number }> {
  let ouvertures = 0
  const issue = await preparerLeDossierDuTour({
    fil: { projectPath: dossier },
    depotPartage: dossier,
    actif: true,
    aLaDemande,
    publicationAuto: true,
    ouvrirCopie: async () => {
      ouvertures += 1
      return { ok: false, motif: 'echec', raison: 'non attendue' }
    },
    passer: () => undefined,
    revenir: () => undefined,
    annoncer: () => undefined,
    dossierExiste: () => true
  })
  return { issue, ouvertures }
}

describe('preparerLeDossierDuTour — lot à branche', () => {
  it.each([true, false])(
    'aucune copie, ni au début ni à la demande (à la demande : %s)',
    async (aLaDemande) => {
      expect(await issuePour(BRANCHE, aLaDemande)).toEqual({ issue: 'rien', ouvertures: 0 })
    }
  )

  it('un dépôt ordinaire garde sa copie à la demande', async () => {
    expect(await issuePour(DEPOT, true)).toEqual({ issue: 'a-la-demande', ouvertures: 0 })
  })
})
