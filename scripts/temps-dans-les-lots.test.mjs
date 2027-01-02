import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  dureeCouverte,
  filsDesLots,
  lecteurDEtape,
  lireLesEtapes,
  posteDuGesteDeLot,
  resumer
} from './temps-dans-les-lots.mjs'

const T0 = Date.parse('2027-01-02T10:00:00Z')
const at = (s) => new Date(T0 + s * 1000).toISOString()
const demande = (s) => ({
  type: 'system',
  subtype: 'status',
  status: 'requesting',
  written_at: at(s)
})
const assistant = (id, outil, usage = {}) => ({
  type: 'assistant',
  message: { id, usage, content: outil ? [{ type: 'tool_use', ...outil }] : [] }
})
const resultat = (id, champs = {}) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...champs }] }
})
const init = {
  type: 'system',
  subtype: 'init',
  cwd: 'D:\\x\\copies-de-taches\\run-abc-1',
  written_at: at(0)
}
/** 10 s de modèle, 90 s de tests, puis 5 s de modèle. */
const evenements = [
  init,
  demande(0),
  { type: 'system', subtype: 'battement', written_at: at(10) },
  assistant(
    'm1',
    { id: 'g1', name: 'Bash', input: { command: 'npx vitest run a.test.ts' } },
    { cache_read_input_tokens: 100, cache_creation_input_tokens: 50 }
  ),
  resultat('g1', { is_error: true }),
  demande(100),
  assistant('m2', undefined, { cache_read_input_tokens: 150 }),
  { type: 'system', subtype: 'battement', written_at: at(105) }
]

describe('temps-dans-les-lots', () => {
  it('compte une seule fois des durées qui se chevauchent, rognées à la fenêtre', () => {
    const intervalles = [
      { de: 5, a: 20 },
      { de: 0, a: 10 },
      { de: 90, a: 200 }
    ]
    expect(dureeCouverte(intervalles, 2, 100)).toBe(28)
  })

  it('range le lanceur d’un projet dans les tests', () => {
    expect(posteDuGesteDeLot({ nom: 'Bash', cible: 'powershell -File tests-cibles.ps1' })).toBe(
      'tests'
    )
    expect(posteDuGesteDeLot({ nom: 'Bash', cible: 'git status' })).toBe('terminal')
  })

  it('sépare le temps du modèle de celui des gestes, et additionne les jetons', () => {
    const lecteur = lecteurDEtape()
    evenements.forEach((e) => lecteur.lire(e))
    const etape = lecteur.fin()
    expect(etape.run).toBe('run-abc-1')
    expect(etape.postes).toEqual({ modèle: 15_000, tests: 90_000 })
    expect(etape).toMatchObject({ appels: 2, lus: 250, ecritsEnCache: 50, premierEnvoi: 150 })
    const r = resumer([{ ...etape, fil: 'conv-1' }])
    expect(r.postes[0]).toMatchObject({ poste: 'tests' })
    expect(r.gestesEnErreur).toBe(1)
  })

  it('ne lit que les étapes des lots, et survit à une dernière ligne coupée', async () => {
    const donnees = mkdtempSync(join(tmpdir(), 'dans-les-lots-'))
    const plans = [{ lots: [{ fil: 'conv-1' }, {}] }]
    expect([...filsDesLots(plans)]).toEqual(['conv-1'])
    const ecrire = (nom, contenu) => writeFileSync(join(donnees, nom), contenu)
    mkdirSync(join(donnees, 'run-stdout'))
    ecrire('plans-de-lots.json', JSON.stringify({ plans }))
    ecrire(
      'fils-des-runs.json',
      JSON.stringify([
        ['run-abc-1', 'conv-1'],
        ['run-def-1', 'conv-2']
      ])
    )
    const texte = evenements.map((e) => JSON.stringify(e)).join('\n')
    ecrire('run-stdout/a.stdout.jsonl', `${texte}\n{"type":"assi`)
    ecrire('run-stdout/b.stdout.jsonl', texte.replaceAll('run-abc-1', 'run-def-1'))
    const etapes = await lireLesEtapes(donnees)
    expect(etapes.map((e) => [e.fil, e.jeton])).toEqual([['conv-1', 'a']])
  })
})
