import { describe, expect, it } from 'vitest'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'
import { ecrireAUnFil, type ContexteFils } from '../conversations/messages-entre-fils-app'
import type { IoJournalFils } from '../../shared/messages-entre-fils'

/*
 * LOTS À BRANCHE, CÔTÉ COORDINATEUR (conv-727) : la copie du lot s'ouvre AVANT son tour, un refus
 * d'ouverture le note en échec sans lancer d'agent, et la validation retire la copie. Un lot sans
 * branche n'appelle rien de tout cela.
 */

interface Appel {
  quoi: 'ouvrir' | 'lancer' | 'retirer'
  fil?: string
  dossier?: string
  prompt?: string
}

function banc(ouvrir?: DepsPlans['ouvrirBranche']): {
  coord: CoordinateurDesPlans
  appels: Appel[]
} {
  const appels: Appel[] = []
  const fils = new Set<string>(['conv-1'])
  let prochain = 100
  let texteJournal = ''
  const io: IoJournalFils = {
    lire: () => texteJournal,
    ajouter: (_p, ligne) => {
      texteJournal += `${ligne}\n`
    }
  }
  const contexte: ContexteFils = {
    dossierDe: (f) => (fils.has(f) ? 'D:/depot' : undefined),
    estActif: (f) => fils.has(f),
    filsActifs: () => [...fils]
  }
  let horloge = 1_000
  let stockage = ''
  const deps: DepsPlans = {
    creerFil: () => {
      const fil = `conv-${prochain++}`
      fils.add(fil)
      return fil
    },
    lancer: async (fil, prompt) => {
      appels.push({ quoi: 'lancer', fil, prompt })
      return { ok: true, turnId: `tour-${fil}` }
    },
    tourActif: () => false,
    existe: (fil) => fils.has(fil),
    ecrire: (de, a, texte) => {
      ecrireAUnFil({ destinataire: a, texte }, { fil: de }, contexte, {
        journal: 'mem',
        io,
        maintenant: horloge
      })
    },
    stockage: {
      lire: () => stockage,
      ecrire: (c) => {
        stockage = c
      }
    },
    maintenant: () => ++horloge,
    nouvelId: () => 'abcdef12',
    dossierDeBranche: (plan, lot) =>
      `D:/data/.autowin-data/branches-de-lots/${plan.id}-${lot.rang}`,
    ouvrirBranche:
      ouvrir ??
      (async (_plan, _lot, fil, dossier) => {
        appels.push({ quoi: 'ouvrir', fil, dossier })
        return { ok: true }
      }),
    retirerBranche: async (_plan, lot, dossier) => {
      appels.push({ quoi: 'retirer', dossier })
      return `copie du lot ${lot.rang} retirée.`
    }
  }
  return { coord: new CoordinateurDesPlans(deps), appels }
}

const CRITERE = 'la PR est ouverte et ses tests passent en local'
const plan = {
  titre: 'Sprint',
  lots: [
    {
      titre: 'Verrou',
      demande: '/build verrou',
      critere: CRITERE,
      branche: 'Feature/A',
      base: 'origin/dev'
    },
    { titre: 'Sans branche', demande: '/build autre', critere: CRITERE }
  ]
}

describe('CoordinateurDesPlans — lots à branche', () => {
  it('ouvre la copie du lot à branche avant son tour, et lui dit où il travaille', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan })
    expect(b.appels.filter((a) => a.quoi === 'ouvrir')).toEqual([
      {
        quoi: 'ouvrir',
        fil: 'conv-100',
        dossier: 'D:/data/.autowin-data/branches-de-lots/plan-abcdef12-1'
      }
    ])
    const ordre = b.appels.filter((a) => a.fil === 'conv-100').map((a) => a.quoi)
    expect(ordre).toEqual(['ouvrir', 'lancer'])
    const prompt = b.appels.find((a) => a.quoi === 'lancer' && a.fil === 'conv-100')?.prompt ?? ''
    expect(prompt).toContain('sur la branche Feature/A, partie de origin/dev')
    // Le lot sans branche part comme avant, sans copie à lui.
    expect(b.appels.some((a) => a.quoi === 'lancer' && a.fil === 'conv-101')).toBe(true)
  })

  it('une copie qui ne s’ouvre pas : le lot échoue, aucun agent ne part dans le dossier du chef', async () => {
    const b = banc(async () => ({ ok: false, erreur: 'git fetch origin a échoué' }))
    const r = (await b.coord.outil('conv-1', { plan })) as { plan: { id: string } }
    expect(b.appels.some((a) => a.quoi === 'lancer' && a.fil === 'conv-100')).toBe(false)
    const etat = b.coord.plans().find((p) => p.id === r.plan.id)
    const lot1 = etat?.lots.find((l) => l.rang === 1)
    expect(lot1?.etat).toBe('echec')
    expect(lot1?.raison).toMatch(
      /copie de la branche Feature\/A non ouverte : git fetch origin a échoué/
    )
  })

  it('la validation retire la copie du lot à branche, et seulement la sienne', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan })
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    const v1 = (await b.coord.outil('conv-1', {
      action: 'valider',
      lot: 1,
      ecart: 'aucun',
      preuve: 'PR ouverte, tests rejoués : code 0'
    })) as { detail: string }
    expect(v1.detail).toContain('copie du lot 1 retirée.')
    await b.coord.outil('conv-1', {
      action: 'valider',
      lot: 2,
      ecart: 'aucun',
      preuve: 'tests rejoués dans le dossier : code 0'
    })
    expect(b.appels.filter((a) => a.quoi === 'retirer')).toEqual([
      { quoi: 'retirer', dossier: 'D:/data/.autowin-data/branches-de-lots/plan-abcdef12-1' }
    ])
  })
})
