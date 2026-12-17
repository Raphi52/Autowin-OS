import { describe, expect, it, vi } from 'vitest'

vi.mock('../runs/murs-store', () => ({ chargerMurs: vi.fn(() => []), enregistrerMur: vi.fn() }))

import { rappelDuTourCoupe, reprendreLesCommandes, type TourCoupe } from './appel-coupe'
import { etatInitialDuTour, type EtatDuTour } from './etat-du-tour'
import type { CommandSpec } from '../commands/types'
import { cleAppelNatif } from '../chat/chat-mcp'

const catalogue = [
  { name: 'remember', description: '', args: {} },
  { name: 'get_state', description: '', args: {}, annotations: { readOnlyHint: true } }
] as unknown as CommandSpec[]

const coupe = (plus: Partial<TourCoupe> = {}): TourCoupe => ({
  fournisseur: 'claude',
  erreur: new Error("You've hit your 5-hour limit"),
  finiA: 0,
  texte: '',
  dejaDit: '',
  commandes: [],
  consignes: [],
  ...plus
})

function reprendre(commandes: TourCoupe['commandes']): {
  etat: EtatDuTour
  avis: string[]
  redemander: ReturnType<typeof reprendreLesCommandes>
} {
  const etat = etatInitialDuTour({
    resumeSessionId: undefined,
    compteAuDepart: undefined,
    blocsDuTour: [],
    maxIter: 5,
    conversationId: undefined,
    snapshot: { runs: [] } as unknown as Parameters<typeof etatInitialDuTour>[0]['snapshot']
  })
  const avis: string[] = []
  const redemander = reprendreLesCommandes(coupe({ commandes }), {
    etat,
    catalogue,
    iteration: 2,
    emit: (e) => avis.push(String('text' in e ? e.text : ''))
  })
  return { etat, avis, redemander }
}

describe('rappelDuTourCoupe — ce que le redémarrage a effacé du fil du tour', () => {
  it('rend le texte déjà dit, chaque commande avec son issue, et les consignes', () => {
    const lignes = rappelDuTourCoupe(
      coupe({
        dejaDit: 'Premier constat.',
        commandes: [
          {
            actionId: '0:0',
            name: 'remember',
            args: { texte: 'a' },
            issue: { ok: true, data: 'ok' }
          },
          { actionId: '0:1', name: 'remember', args: {}, issue: { ok: false, data: 'refusé' } },
          { actionId: 'natif:1:0', name: 'remember', args: { texte: 'b' } }
        ],
        consignes: ['Plus court.']
      })
    )
    expect(lignes).toHaveLength(3)
    expect(lignes[0]).toBe('TU AS ÉMIS: Premier constat.')
    expect(lignes[1]).toContain('remember {"texte":"a"} → ok')
    expect(lignes[1]).toContain('remember {} → ERREUR refusé')
    expect(lignes[1]).toContain('remember {"texte":"b"} → issue inconnue')
    expect(lignes[2]).toContain('Plus court.')
  })

  it('n’ajoute rien quand le tour n’avait encore rien fait', () => {
    expect(rappelDuTourCoupe(coupe())).toEqual([])
  })
})

describe('reprendreLesCommandes — une commande faite n’est pas refaite', () => {
  const faite = {
    actionId: 'natif:2:3',
    name: 'remember',
    args: { texte: 'a', lien: 'b' },
    issue: { ok: true, data: { range: 'ici' } }
  }

  it('ressert le résultat d’avant une fois, quel que soit l’ordre des arguments, puis laisse passer', () => {
    const { avis, redemander } = reprendre([faite])
    const resservie = redemander('remember', { lien: 'b', texte: 'a' })
    expect(resservie).toMatchObject({ ok: true, data: expect.stringContaining('{"range":"ici"}') })
    expect(avis).toEqual(['remember : déjà exécutée avant le redémarrage, non rejouée'])
    expect(redemander('remember', faite.args)).toBeUndefined()
  })

  it('un échec d’avant reste un échec, jamais un succès inventé', () => {
    const { redemander } = reprendre([{ ...faite, issue: { ok: false, data: 'disque plein' } }])
    expect(redemander('remember', faite.args)).toMatchObject({
      ok: false,
      error: expect.stringContaining('disque plein')
    })
  })

  it.each([
    ['d’autres arguments', 'remember', { texte: 'c' }, [faite]],
    ['une lecture', 'get_state', {}, [{ ...faite, name: 'get_state', args: {} }]],
    ['une commande sans résultat connu', 'remember', faite.args, [{ ...faite, issue: undefined }]]
  ])('laisse passer %s', (_cas, nom, args, commandes) => {
    const { redemander, avis } = reprendre(commandes)
    expect(redemander(nom, args)).toBeUndefined()
    expect(avis).toEqual([])
  })

  it('rend au tour ce que ses commandes lui avaient appris : numéros, action, run déjà lancé', () => {
    const { etat } = reprendre([
      faite,
      { actionId: 'natif:1:9', name: 'orchestrate', args: {}, issue: { ok: true } }
    ])
    expect(etat.appelNatifIndex).toBe(4)
    expect(etat.anyActionExecuted).toBe(true)
    expect(etat.orchestrationIssued).toBe(true)
    expect(etat.executesParCanalNatif.has(cleAppelNatif('remember', faite.args))).toBe(true)
  })
})
