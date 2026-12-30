import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  PEREMPTION_REPRISE_MS,
  cheminReprise,
  consommerReprise,
  estUneConsigneDeRedemarrage,
  poserReprise
} from './redemarrage-reprise'
import { delaiDeReprise, ESSAIS_MAX } from '../store/delai-de-reprise'
import {
  NOTE_REPRISE_APRES_ARRET,
  estUnTourArrete,
  noteRepriseApresArret
} from './reprise-apres-arret'
import { RESUME_STALE_AFTER_MS, resumeIsStale } from '../../shared/resume-staleness'

let racine: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'redemarrage-'))
})
afterEach(() => rmSync(racine, { recursive: true, force: true }))

const poser = (consigne: string, poseeA = 1_000, conversationId = 'conv-1'): void =>
  void poserReprise(racine, { conversationId, consigne, poseeA })

describe('une reprise après redémarrage, à la milliseconde près', () => {
  it('posée à l’instant du démarrage, elle est de ce processus ; juste avant, elle est rendue', () => {
    poser('reprends')
    expect(consommerReprise(racine, 1_000, 1_000)).toBeNull()
    expect(existsSync(cheminReprise(racine, 'conv-1'))).toBe(true)
    expect(consommerReprise(racine, 1_001, 1_001)).toMatchObject({ consigne: 'reprends' })
    expect(existsSync(cheminReprise(racine, 'conv-1'))).toBe(false)
  })

  it('vaut quinze minutes pile, plus après', () => {
    const fin = 1_000 + PEREMPTION_REPRISE_MS
    poser('reprends')
    expect(consommerReprise(racine, fin, fin)).not.toBeNull()
    poser('reprends')
    expect(consommerReprise(racine, fin + 1, fin)).toBeNull()
    expect(existsSync(cheminReprise(racine, 'conv-1'))).toBe(false)
  })

  it('une raison blanche ou un autre fichier du dossier sont ignorés', () => {
    poserReprise(racine, { conversationId: ' conv-1 ', consigne: ' x ', raison: ' ', poseeA: 1 })
    writeFileSync(join(racine, 'redemarrage', 'reprises', 'note.txt'), '{}')
    writeFileSync(cheminReprise(racine, 'conv-0'), JSON.stringify({ consigne: 'sans fil' }))
    expect(consommerReprise(racine, 10, 10)).toEqual({
      conversationId: 'conv-1',
      consigne: 'x',
      poseeA: 1
    })
  })

  it('reconnaît les 50 dernières consignes rendues, pas la plus ancienne ni un message absent', () => {
    const rendre = (n: number): void => {
      poser(`consigne ${n}`)
      consommerReprise(racine, 2_000, 2_000)
    }
    for (let n = 1; n <= 50; n++) rendre(n)
    expect(estUneConsigneDeRedemarrage(' consigne 1 ')).toBe(true)
    rendre(51)
    expect(estUneConsigneDeRedemarrage('consigne 1')).toBe(false)
    expect(estUneConsigneDeRedemarrage('consigne 2')).toBe(true)
    expect(estUneConsigneDeRedemarrage(undefined)).toBe(false)
    expect(estUneConsigneDeRedemarrage('  ')).toBe(false)
  })
})

describe('les autres bornes de la reprise', () => {
  it('un instant de 36 heures pile se reprend encore', () => {
    expect(resumeIsStale(0, RESUME_STALE_AFTER_MS)).toBe(false)
    expect(resumeIsStale(0, RESUME_STALE_AFTER_MS + 1)).toBe(true)
  })

  it('les délais vont du premier au dernier essai, puis s’arrêtent', () => {
    expect([-1, Number.NaN, 0, 0.9, 1].map(delaiDeReprise)).toEqual([
      5_000, 5_000, 5_000, 5_000, 15_000
    ])
    expect(delaiDeReprise(ESSAIS_MAX - 1)).toBe(1_800_000)
    expect(delaiDeReprise(ESSAIS_MAX)).toBeNull()
  })

  it('la note d’arrêt suit le dernier message de l’agent, consignes sautées', () => {
    const moi = { role: 'user' }
    const coupe = { role: 'assistant', arrete: true }
    expect(noteRepriseApresArret([])).toBe('')
    expect(noteRepriseApresArret([moi])).toBe('')
    expect(noteRepriseApresArret([coupe, moi])).toBe(NOTE_REPRISE_APRES_ARRET)
    expect(noteRepriseApresArret([coupe, { ...moi, orientation: true }, moi])).toBe(
      NOTE_REPRISE_APRES_ARRET
    )
    expect(noteRepriseApresArret([coupe, moi, moi])).toBe('')
    expect(noteRepriseApresArret([{ role: 'assistant' }, moi])).toBe('')
    expect(noteRepriseApresArret([moi, coupe])).toBe('')
    expect(estUnTourArrete(undefined)).toBe(false)
    expect(estUnTourArrete({ role: 'assistant', status: 'completed' })).toBe(false)
    expect(estUnTourArrete({ role: 'assistant', status: 'cancelled' })).toBe(true)
    expect(estUnTourArrete({ role: 'user', status: 'cancelled' })).toBe(false)
  })
})
