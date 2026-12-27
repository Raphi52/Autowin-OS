import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { controlees, quantile, reconstituer } from './duree-des-integrations.mjs'
import { resumerLesPassages } from './temps-des-tours.mjs'

const MIN = 60_000
const fins = (objet) =>
  new Map(Object.entries(objet).map(([fil, t]) => [fil, t.map((x) => x * MIN)]))
const issue = (fil, a, sorte = 'entre') => ({ fil, a: a * MIN, sorte })
const enMinutes = (lignes) =>
  lignes.map((l) => [l.fil, l.attente / MIN, l.controles / MIN, l.reprise])

/**
 * La VRAIE commande : vitest lit le TypeScript lui-même et resterait vert alors que le Node 20 du terminal refuse un
 * `.ts` importé. Le refus n'existe que dans les parties du message : le lire traverse `src/shared/chat-turn.ts`.
 */
describe('node scripts/duree-des-integrations.mjs', () => {
  it('relève un refus écrit dans les parties d’un message, quel que soit le Node installé', () => {
    const donnees = mkdtempSync(join(tmpdir(), 'aos-duree-integrations-'))
    try {
      const fin = Date.now() - 10 * MIN
      const parts = [{ kind: 'text', text: '⛔ Envoi refusé : tests rouges' }]
      const messages = [{ role: 'assistant', content: '', parts, ts: fin + 5 * MIN }]
      writeFileSync(
        join(donnees, 'conversations.json'),
        JSON.stringify([{ id: 'conv-1', messages }])
      )
      writeFileSync(join(donnees, 'demarrages.jsonl'), '')
      mkdirSync(join(donnees, 'turn-journals', 'conv-1'), { recursive: true })
      writeFileSync(
        join(donnees, 'turn-journals', 'conv-1', 'tour.jsonl'),
        JSON.stringify({ kind: 'done', at: fin })
      )
      const script = fileURLToPath(new URL('./duree-des-integrations.mjs', import.meta.url))
      const r = spawnSync(process.execPath, [script, '--donnees', donnees, '--json'], {
        encoding: 'utf8',
        timeout: 60_000
      })
      expect(r.stderr).toBe('')
      expect(r.status).toBe(0)
      expect(JSON.parse(r.stdout)).toMatchObject([
        { fil: 'conv-1', sorte: 'refuse', controles: 5 * MIN }
      ])
    } finally {
      rmSync(donnees, { recursive: true, force: true })
    }
  }, 90_000)
})

describe('durée des intégrations', () => {
  it('seule dans la file : tout le temps est du contrôle', () => {
    const lignes = reconstituer({ fins: fins({ a: [0] }), issues: [issue('a', 6)], demarrages: [] })
    expect(enMinutes(lignes)).toEqual([['a', 0, 6, false]])
  })

  it('finie pendant une autre : elle attend l’issue de la première, refusée ou non', () => {
    const lignes = reconstituer({
      fins: fins({ a: [0], b: [2] }),
      issues: [issue('b', 13), issue('a', 10, 'refuse')],
      demarrages: []
    })
    expect(enMinutes(lignes)).toEqual([
      ['a', 0, 10, false],
      ['b', 8, 3, false]
    ])
  })

  it('une file par projet depuis sa bascule ; avant, une seule pour tous', () => {
    const deux = (depart) => ({
      fins: fins({ a: [depart], b: [depart + 2] }),
      issues: [
        { ...issue('a', depart + 10), depot: 'autowin' },
        { ...issue('b', depart + 13), depot: 'jeu' }
      ],
      demarrages: [],
      parProjetDepuis: 100 * MIN
    })
    expect(enMinutes(reconstituer(deux(0)))[1]).toEqual(['b', 8, 3, false])
    expect(enMinutes(reconstituer(deux(100)))[1]).toEqual(['b', 0, 11, false])
  })

  it('un redémarrage entre la fin du tour et l’issue, ou un second résultat : une reprise', () => {
    const coupee = reconstituer({
      fins: fins({ a: [0] }),
      issues: [issue('a', 30)],
      demarrages: [5 * MIN]
    })
    expect(coupee[0].reprise).toBe(true)
    const refaite = reconstituer({
      fins: fins({ a: [0] }),
      issues: [issue('a', 4, 'refuse'), issue('a', 60)],
      demarrages: []
    })
    expect(refaite.map((l) => l.reprise)).toEqual([false, true])
  })

  it('sans fin de tour avant elle, une issue n’est pas mesurable', () => {
    expect(
      reconstituer({ fins: fins({ a: [9] }), issues: [issue('a', 3)], demarrages: [] })
    ).toEqual([])
  })

  it('une issue rendue sans contrôle, ou une reprise, ne compte pas dans les durées', () => {
    const lignes = reconstituer({
      fins: fins({ interdit: [0], a: [1], b: [20] }),
      issues: [issue('interdit', 0.05, 'refuse'), issue('a', 9), issue('b', 40)],
      demarrages: [30 * MIN]
    })
    expect(controlees(lignes).map((l) => l.fil)).toEqual(['a'])
  })

  it('passages : durées par dépôt et par nom, verts réutilisés comptés à part', () => {
    const note = (jour, passage, dureeMs, plus) =>
      JSON.stringify({ ts: `2026-12-${jour}T10:00:00Z`, depot: 'A', passage, dureeMs, ...plus })
    const texte = [
      note('01', 'tests', 99),
      note('20', 'tests', 10),
      note('21', 'tests', 1, { reutilise: true }),
      note('21', 'typage', 5),
      '{"ts":"2026-12-2'
    ].join('\n')
    expect(resumerLesPassages(texte, Date.parse('2026-12-10'))).toEqual([
      { depot: 'A', passage: 'tests', durees: [10], coupes: [], reutilises: 1 },
      { depot: 'A', passage: 'typage', durees: [5], coupes: [], reutilises: 0 }
    ])
  })

  it('quantile : la valeur sous laquelle tombe la part demandée', () => {
    expect(quantile([5, 1, 3, 2, 4], 0.5)).toBe(3)
    expect(quantile([], 0.9)).toBe(0)
  })
})
