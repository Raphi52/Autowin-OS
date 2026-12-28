import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { releverLesAlertes } from './alertes-des-tests.mjs'

const DEBUT = Date.parse('2026-12-24T00:00:00Z')
const MIN = 60_000

/** Un contrôle tel que l'app le note : ses passages, puis l'étape « tests » qui les englobe. */
function controle(rang, passages, issue, plus = {}, fil = 'conv-1') {
  const debut = DEBUT + rang * 60 * MIN
  const note = (minute, reste) => ({
    ts: new Date(debut + minute * MIN).toISOString(),
    fil,
    depot: 'AutoWinOS',
    dureeMs: MIN,
    ...reste
  })
  return [
    ...passages.map(([passage, code], i) => note(i + 1, { passage, issue: code })),
    note(passages.length + 1, {
      passage: 'tests',
      issue,
      ...plus,
      dureeMs: (passages.length + 1) * MIN
    })
  ]
}
const texte = (...controles) =>
  controles
    .flat()
    .map((n) => JSON.stringify(n))
    .join('\n')

const ROUGE = ['tests concernés', 'code 1']
const SEULES = (code) => ['suites rouges rejouées seules', `code ${code}`]
const BASE = (code) => ['comparaison à la base', `code ${code}`]

describe('alertes des tests', () => {
  it('anciennes lignes sans noms : la cause se déduit des passages', () => {
    const [releve] = releverLesAlertes(
      texte(
        controle(0, [['tests concernés', 'code 0']], 'vert'),
        controle(1, [ROUGE, SEULES(0)], 'vert'),
        controle(2, [ROUGE, SEULES(1), BASE(1), BASE(1)], 'vert'),
        controle(3, [ROUGE, SEULES(1), BASE(0), BASE(0)], 'vert'),
        controle(4, [ROUGE, SEULES(1), BASE(0), BASE(1)], 'echec'),
        controle(5, [ROUGE], 'non-verifie'),
        controle(6, [['tests concernés', 'sans code de sortie']], 'echec')
      ),
      DEBUT
    )
    expect(releve).toEqual({
      depot: 'AutoWinOS',
      controles: 7,
      avecRouge: 5,
      coupes: 1,
      causes: { instable: 1, dejaRouge: 1, dAilleurs: 1, duChangement: 1, sansConclusion: 1 },
      sansNom: 5,
      fichiers: []
    })
  })

  it('lignes nommées : chaque fichier sous sa cause, le plus souvent en alerte d’abord', () => {
    const passages = [ROUGE, SEULES(1), BASE(1), BASE(1)]
    const [releve] = releverLesAlertes(
      texte(
        controle(0, passages, 'vert', {
          alertes: {
            instablesSousCharge: ['b.test.ts'],
            dejaRouges: ['a.test.ts'],
            rougesDAilleurs: ['c.test.ts']
          }
        }),
        controle(1, passages, 'echec', { alertes: { testsEnEchec: ['b.test.ts'] } })
      ),
      DEBUT
    )
    expect(releve.causes).toEqual({
      instable: 1,
      dejaRouge: 1,
      dAilleurs: 1,
      duChangement: 1,
      sansConclusion: 0
    })
    expect(releve.sansNom).toBe(0)
    expect(releve.fichiers).toEqual([
      { fichier: 'b.test.ts', alertes: 2, causes: { instable: 1, duChangement: 1 } },
      { fichier: 'a.test.ts', alertes: 1, causes: { dejaRouge: 1 } },
      { fichier: 'c.test.ts', alertes: 1, causes: { dAilleurs: 1 } }
    ])
  })

  it('ne mélange ni deux fils ni deux périodes, et saute les lignes coupées et les verts réutilisés', () => {
    const [releve] = releverLesAlertes(
      [
        texte(controle(-24, [ROUGE, SEULES(0)], 'vert')),
        '{"ts":"2026-12-24T',
        'null',
        texte(
          controle(1, [ROUGE, SEULES(0)], 'vert'),
          controle(1, [['tests concernés', 'code 0']], 'vert', {}, 'conv-2'),
          controle(2, [], 'vert', { reutilise: true })
        )
      ].join('\n'),
      DEBUT
    )
    expect(releve).toMatchObject({ controles: 2, avecRouge: 1, causes: { instable: 1 } })
  })

  it('en commande : affiche les parts et les fichiers ; un nombre de jours faux est refusé', () => {
    const dossier = mkdtempSync(join(tmpdir(), 'aw-alertes-'))
    const lancer = (...args) =>
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL('./alertes-des-tests.mjs', import.meta.url)),
          '--donnees',
          dossier,
          ...args
        ],
        { encoding: 'utf8', stdio: 'pipe', windowsHide: true }
      )
    try {
      const ligne = {
        ts: new Date().toISOString(),
        fil: 'conv-1',
        depot: 'AutoWinOS',
        passage: 'tests',
        dureeMs: 5,
        issue: 'vert',
        alertes: { instablesSousCharge: ['a.test.ts'] }
      }
      writeFileSync(join(dossier, 'passages-de-controle.jsonl'), `${JSON.stringify(ligne)}\n`)
      const sortie = lancer('--jours', '1')
      expect(sortie).toContain('instable (vert rejoué seul) : 1 (100 %)')
      expect(sortie).toContain('a.test.ts')
      expect(() => lancer('--jours', 'x')).toThrow(/Usage/)
    } finally {
      rmSync(dossier, { recursive: true, force: true })
    }
  })
})
