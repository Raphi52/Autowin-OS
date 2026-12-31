import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * UN LOT FINI NE RETIENT PLUS SES FICHIERS CONTRE SON PLAN. Vrai registre sur disque, vrai refus.
 * Entrée qui rougit si la correction est fausse : le lot 2 édite README.md juste après la fin du lot 1,
 * dans un dossier sans git (rien ne prouve le fichier commité).
 */
const donnees = vi.hoisted(() => ({ racine: '' }))
vi.mock('../app/app-data', async (original) => ({
  ...(await original<object>()),
  autowinAppDataRoot: () => donnees.racine
}))

import {
  cederReservationsDuPlan,
  refusReservationEdition
} from '../fichiers/reservation-fichiers-app'
import type { IssueDuTour, LotDuPlan } from '../../shared/plan-de-lots'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

const prouve: IssueDuTour = { ok: true, orchestrationReussie: true }
const reception = { preuve: 'Test rejoué sur le résultat du lot, code 0', ecart: 'aucun' }
const lot = (rang: number): object => ({
  titre: `Écran ${rang}`,
  demande: `Corrige l’écran ${rang}`,
  critere: 'Le parcours de cet écran passe ses tests.',
  ...(rang > 1
    ? { apres: [rang - 1], motifApres: 'reprend le texte écrit par le lot d’avant' }
    : {})
})

let readme = ''
beforeEach(() => {
  donnees.racine = mkdtempSync(join(tmpdir(), 'reservations-du-plan-'))
  readme = join(donnees.racine, 'README.md')
})
afterEach(() => rmSync(donnees.racine, { recursive: true, force: true }))

async function banc(extra: Partial<DepsPlans> = {}): Promise<{
  coord: CoordinateurDesPlans
  fin: (rang: number, issue?: IssueDuTour) => Promise<void>
  etat: (rang: number) => LotDuPlan['etat']
}> {
  let prochain = 1
  let contenu = ''
  const coord = new CoordinateurDesPlans({
    creerFil: () => `fil-${prochain++}`,
    tourActif: () => false,
    existe: () => true,
    ecrire: () => {},
    lancer: async (fil) => ({ ok: true, turnId: `tour-${fil}` }),
    stockage: { lire: () => contenu, ecrire: (c) => void (contenu = c) },
    jugerPlan: async () => ({ ok: true, detail: 'Vérifié.' }),
    journaliser: () => {},
    cederReservations: cederReservationsDuPlan,
    ...extra
  })
  await coord.outil('chef', { plan: { lots: [lot(1), lot(2)] } })
  return {
    coord,
    fin: (rang, issue = prouve) => coord.surFinDeTour(`fil-${rang}`, issue),
    etat: (rang) => coord.plans()[0].lots[rang - 1].etat
  }
}

describe('réservations de fichiers d’un lot fini', () => {
  it('le lot suivant édite aussitôt le même fichier ; un fil hors plan reste refusé', async () => {
    const b = await banc()
    expect(refusReservationEdition('fil-1', readme)).toBeUndefined()
    await b.fin(1)
    expect(b.etat(2)).toBe('en-cours')
    expect(refusReservationEdition('etranger', readme)).toContain('fil-1')
    expect(refusReservationEdition('fil-2', readme)).toBeUndefined()
    // Le lot 2 travaille : le fichier est à lui, même face au lot fini.
    expect(refusReservationEdition('fil-1', readme)).toContain('fil-2')
  })

  it('un lot encore au travail garde ses fichiers, même face au chef', async () => {
    await banc()
    refusReservationEdition('fil-1', readme)
    expect(refusReservationEdition('chef', readme)).toContain('fil-1')
  })

  it('un lot rendu au chef lui cède ses fichiers ; renvoyé en correction, il les reprend', async () => {
    const b = await banc()
    refusReservationEdition('fil-1', readme)
    const autre = join(donnees.racine, 'autre.md')
    refusReservationEdition('fil-1', autre)
    await b.fin(1, { ok: true })
    expect(b.etat(1)).toBe('a-recevoir')
    expect(refusReservationEdition('chef', readme)).toBeUndefined()
    await b.coord.outil('chef', {
      action: 'refuser',
      lot: 1,
      motif: 'Le parcours échoue encore à l’étape 2, rends-le vert.'
    })
    expect(b.etat(1)).toBe('en-cours')
    expect(refusReservationEdition('chef', autre)).toContain('fil-1')
  })

  it.each([
    ['en échec', { ok: false, annule: true, erreur: 'panne' }, 'echec'],
    [
      'en attente de publication',
      {
        ok: true,
        echecOrchestration:
          'blocage d’intégration: base-dirty — cause: des fichiers non committés de la base bloquent la publication — fichiers en cause: README.md'
      },
      'attend-publication'
    ]
  ] as const)('un lot %s garde ses fichiers', async (_, issue, etat) => {
    const b = await banc()
    refusReservationEdition('fil-1', readme)
    await b.fin(1, issue)
    expect(b.etat(1)).toBe(etat)
    expect(refusReservationEdition('chef', readme)).toContain('fil-1')
  })

  it('un lot en échec validé par le chef cède ses fichiers', async () => {
    const b = await banc()
    refusReservationEdition('fil-1', readme)
    await b.fin(1, { ok: false, annule: true, erreur: 'panne' })
    await b.coord.outil('chef', { action: 'valider', lot: 1, ...reception })
    expect(refusReservationEdition('fil-2', readme)).toBeUndefined()
  })

  it('une édition faite dans le fil du lot APRÈS sa fin n’est pas cédée', async () => {
    const b = await banc()
    await b.fin(1)
    expect(refusReservationEdition('fil-1', readme, Date.now() + 60_000)).toBeUndefined()
    await b.fin(2)
    expect(refusReservationEdition('chef', readme)).toContain('fil-1')
  })

  it('copies séparées : le registre n’est pas touché', async () => {
    const ceder = vi.fn()
    const b = await banc({
      cederReservations: ceder,
      dossierDuFil: () => donnees.racine,
      copiesSeparees: () => true
    })
    await b.fin(1)
    expect(ceder).not.toHaveBeenCalled()
  })
})
