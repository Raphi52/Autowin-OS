import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { lotsAPartir } from '../src/shared/plan-de-lots'
import {
  attentes,
  attentesApresTravail,
  etapesDesLots,
  parallelismeReel,
  relever,
  sansAttenteDeFichier
} from './temps-des-lots.mjs'

const H = 3_600_000
const lot = (rang, debut, fin, extra = {}) => ({
  rang,
  titre: `Lot ${rang}`,
  fichiers: [],
  apres: [],
  etat: 'fait',
  debut: debut * H,
  fin: fin * H,
  ...extra
})
const plan = (lots, extra = {}) => ({
  id: 'plan-1',
  titre: 'Essai',
  creeLe: 1 * H,
  parallele: 20,
  statut: 'termine',
  lots,
  ...extra
})

describe('temps des lots', () => {
  it('deux lots côte à côte font deux lots à la fois, deux à la suite en font un', () => {
    expect(parallelismeReel(plan([lot(1, 1, 3), lot(2, 1, 3)])).aLaFois).toBe(2)
    expect(parallelismeReel(plan([lot(1, 1, 3), lot(2, 3, 5)])).aLaFois).toBe(1)
  })

  it('un lot relancé après le départ de la suite ne compte que jusqu’à ce départ', () => {
    const p = plan([lot(1, 1, 9), lot(2, 3, 5, { apres: [1] })])
    expect(parallelismeReel(p).travail).toBe(4 * H)
  })

  it('range l’attente d’un lot par cause, et tait un départ normal', () => {
    const fichiers = ['Serveur\\Import\\']
    const p = plan([
      lot(1, 1, 5, { fichiers: ['serveur/import'] }),
      lot(2, 5, 6, { fichiers }),
      lot(3, 5, 6, { apres: [1] }),
      lot(4, 7, 8, { apres: [2], raison: 'validé par le chef : capture lue' })
    ])
    p.lots[1].raison = 'validé par le chef : capture lue'
    expect(attentes(p)).toEqual([
      { rang: 2, ms: 4 * H, cause: 'un lot en vol annonçait le même fichier' },
      { rang: 4, ms: 1 * H, cause: 'réception du prérequis par le chef' }
    ])
  })

  it('compte le temps entre le travail fini et le lot « fait », selon qui l’a reconnu', () => {
    const trace = (turnId, heure, type, actor = 'agent') => ({
      turnId,
      type,
      actor: { id: actor },
      timestamp: new Date(heure * H).toISOString()
    })
    const traces = {
      // Le second tour ne fait que constater, et la dernière réponse suit la fin du lot.
      'conv-1': [
        trace('t1', 2, 'model-response'),
        trace('t1', 3, 'gate'),
        trace('t2', 5, 'tool-call', 'orchestrator'),
        trace('t3', 9, 'model-response')
      ],
      'conv-2': [trace('t1', 2, 'tool-call')]
    }
    const p = plan([
      lot(1, 1, 7, { fil: 'conv-1', raison: 'validé par le chef : capture lue' }),
      lot(2, 1, 3, { fil: 'conv-2', raison: 'contrôles automatiques réussis' }),
      lot(3, 1, 3, { fil: 'conv-sans-trace' }),
      lot(4, 1, 3, { fil: 'conv-2', etat: 'en-cours' })
    ])
    expect(attentesApresTravail([p], (fil) => traces[fil] ?? [])).toEqual({
      'reconnus par le chef': { lots: 1, ms: 4 * H, duree: 6 * H },
      'reconnus par les contrôles': { lots: 1, ms: 1 * H, duree: 2 * H }
    })
  })

  it('le rejeu suit les vraies règles : mêmes fichiers en série, puis ensemble', () => {
    const fichiers = ['Serveur/Import']
    const p = plan([
      lot(1, 1, 3, { fichiers }),
      lot(2, 3, 5, { fichiers }),
      lot(3, 5, 7, { fichiers, apres: [2] })
    ])
    const [ligne] = relever([p], lotsAPartir).lignes
    expect(ligne).toMatchObject({ duree: 6 * H, partage: 6 * H, copies: 4 * H, libres: 2 * H })
  })

  it('garde l’attente d’un lot qui ne partage aucun fichier', () => {
    const p = plan([
      lot(1, 1, 3, { fichiers: ['a.ts'] }),
      lot(2, 3, 5, { fichiers: ['b.ts'], apres: [1] })
    ])
    expect(sansAttenteDeFichier(p).lots[1].apres).toEqual([1])
  })

  it('découpe la durée d’un lot : essais ratés, agent, entrée, reconnaissance', () => {
    const evenement = (turnId, heure, type, acteur = 'claude') => ({
      turnId,
      timestamp: new Date(heure * H).toISOString(),
      type,
      actor: { id: acteur }
    })
    const trace = [
      evenement('rate', 1, 'message', 'user'),
      evenement('rate', 2, 'model-response'),
      evenement('bon', 4, 'message', 'user'),
      evenement('bon', 5, 'model-response'),
      // Un geste de l'app, pas de l'agent : il fait partie de l'entrée.
      evenement('bon', 7, 'tool-call', 'orchestrator'),
      // Une note de l'app, sans agent, ne passe pas pour le dernier essai.
      evenement('note', 8, 'message', 'user'),
      // Après la fin du lot : un autre travail du même fil.
      evenement('apres', 20, 'model-response')
    ]
    const p = plan([lot(1, 1, 10, { fil: 'conv-1' }), lot(2, 1, 10, { fil: 'sans-trace' })])
    expect(etapesDesLots([p], (fil) => (fil === 'conv-1' ? trace : []))).toEqual({
      lots: 1,
      ms: {
        'essais ratés avant le bon': 3 * H,
        'agent au dernier essai': 1 * H,
        'attente et contrôle d’entrée': 2 * H,
        'lot entré, pas encore reconnu fini': 3 * H
      }
    })
  })

  it('ne rejoue pas un plan dont un lot n’a pas fini', () => {
    const p = plan([lot(1, 1, 3), lot(2, 1, 3), { ...lot(3, 0, 0), etat: 'a-faire' }])
    expect(relever([p], lotsAPartir).lignes).toEqual([])
  })
})

/**
 * La VRAIE commande, lancée par le Node qui joue la suite : les règles de départ se chargent depuis le TypeScript
 * (`src/shared/plan-de-lots.ts`), dont les imports n'ont pas d'extension. Sous le Node 20 du poste, `tsImport`
 * de tsx les laissait au résolveur de Node, qui ne les trouvait pas : « Cannot find module './branche-de-lot' ».
 */
describe('node scripts/temps-des-lots.mjs', () => {
  it('rejoue un plan fini sans planter, quel que soit le Node installé', () => {
    const donnees = mkdtempSync(join(tmpdir(), 'aos-temps-des-lots-'))
    try {
      writeFileSync(
        join(donnees, 'plans-de-lots.json'),
        JSON.stringify({ plans: [plan([lot(1, 1, 3, { fil: 'conv-1' }), lot(2, 1, 3)])] })
      )
      // La dernière ligne, coupée en pleine écriture, ne fait perdre que la sienne.
      mkdirSync(join(donnees, 'causal-trace'))
      const reponse = { turnId: 't1', type: 'model-response', timestamp: new Date(2 * H) }
      writeFileSync(
        join(donnees, 'causal-trace', 'conv-1.jsonl'),
        `${JSON.stringify(reponse)}\n{"coupée`
      )
      const script = fileURLToPath(new URL('./temps-des-lots.mjs', import.meta.url))
      const r = spawnSync(process.execPath, [script, '--donnees', donnees, '--json'], {
        encoding: 'utf8',
        timeout: 60_000
      })
      expect(r.stderr).toBe('')
      expect(r.status).toBe(0)
      const releve = JSON.parse(r.stdout)
      expect(releve.lignes).toHaveLength(1)
      expect(releve.etapes.lots).toBe(1)
      expect(releve.apresTravail['reconnus par les contrôles'].lots).toBe(1)
    } finally {
      rmSync(donnees, { recursive: true, force: true })
    }
  }, 90_000)
})
