import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EtatDuLot, PlanDeLots, StatutDuPlan } from '../../shared/plan-de-lots-contrats'
import { cleDuProjet } from '../git/file-par-projet'
import { desLotsTravaillent } from './controle-d-un-lot'

const jeu = join(tmpdir(), 'projet-jeu-absent')
const plan = (
  statut: StatutDuPlan,
  etat: EtatDuLot,
  dossier: string | undefined = jeu
): PlanDeLots => ({ statut, dossier, lots: [{ rang: 1, etat }] }) as unknown as PlanDeLots

describe('desLotsTravaillent', () => {
  it.each<[StatutDuPlan, EtatDuLot, boolean]>([
    ['en-cours', 'en-cours', true],
    ['en-cours', 'attend-publication', true],
    ['en-cours', 'a-faire', false],
    ['en-cours', 'fait', false],
    // Ses lots gardent la suite entière : les faire passer d'abord ne leur gagnerait rien.
    ['arrete', 'en-cours', false]
  ])('plan %s, lot %s : %s', (statut, etat, attendu) => {
    expect(desLotsTravaillent([plan(statut, etat)], cleDuProjet(jeu))).toBe(attendu)
  })

  it('les lots d’un autre projet ne comptent pas, ni un plan sans dossier connu', () => {
    const cle = cleDuProjet(join(tmpdir(), 'autre-projet-absent'))
    expect(desLotsTravaillent([plan('en-cours', 'en-cours')], cle)).toBe(false)
    const sansDossier = { ...plan('en-cours', 'en-cours'), dossier: undefined }
    expect(desLotsTravaillent([sansDossier], cleDuProjet(jeu))).toBe(false)
  })
})
