import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { principal } from './gels-classement.mjs'
import {
  basculePendant,
  heuresDesBascules,
  NOM_CHANGEMENT_DE_SESSION,
  nommableParUneBascule
} from './gels-sessions.mjs'

/* Lignes réelles de gels.jsonl du 2026-12-25, et l'heure de la reconnexion lue dans Windows. */
const GEL = {
  ts: '2026-12-25T10:28:09.800Z',
  blocageMs: 7501,
  operation: 'inconnu',
  cause: 'entree-sortie-bloquante'
}
const RECONNEXION = Date.parse('2026-12-25T10:28:03.753Z')

const dossiers = []
afterEach(() => {
  for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
})

function classer(gels, lireBascules) {
  const dossier = mkdtempSync(join(tmpdir(), 'gels-sessions-'))
  dossiers.push(dossier)
  const journal = join(dossier, 'gels.jsonl')
  writeFileSync(journal, gels.map((g) => JSON.stringify(g)).join('\n'))
  const lignes = []
  const code = principal(
    ['--journal', journal, '--depuis', '2026-12-25T00:00:00Z', '--json'],
    (l) => lignes.push(l),
    { lireBascules }
  )
  expect(code).toBe(0)
  return JSON.parse(lignes[0])
}

describe('gels dus à un changement de session Windows', () => {
  it('nomme un gel inconnu, et un gel nommé par un relevé isolé, quand la session bascule', () => {
    const c = classer(
      [GEL, { ...GEL, operation: 'profil: realCanonique', indice: 'ipc:git:branch' }],
      () => [RECONNEXION]
    )
    expect(c.fenetre.map((o) => [o.operation, o.gels])).toEqual([[NOM_CHANGEMENT_DE_SESSION, 2]])
  })

  it('laisse « inconnu » un gel sans bascule, et le dit', () => {
    const c = classer([GEL], () => [RECONNEXION - 60_000, RECONNEXION + 60_000])
    expect(c.fenetre[0].operation).toBe('inconnu')
    expect(c.bascules).toBe('lues')
  })

  it('journal de Windows illisible : les gels restent inconnus et le classement le signale', () => {
    const c = classer([GEL], () => undefined)
    expect(c.fenetre[0].operation).toBe('inconnu')
    expect(c.bascules).toBe('illisibles')
  })

  it('n’interroge pas Windows quand aucun gel n’en a besoin', () => {
    const c = classer([{ ...GEL, operation: 'readFileSync' }], () => {
      throw new Error('lecture inutile')
    })
    expect(c.bascules).toBe('sans-objet')
  })

  it('ne prend jamais la place d’une mesure : calcul, opération nommée, cumul', () => {
    expect(nommableParUneBascule(GEL)).toBe(true)
    expect(nommableParUneBascule({ ...GEL, cause: 'boucle-tenue' })).toBe(false)
    expect(nommableParUneBascule({ ...GEL, operation: 'execFileSync reg query' })).toBe(false)
    expect(
      nommableParUneBascule({
        ...GEL,
        accumulation: [{ operation: 'readSync', cumulMs: 5000, appels: 3 }]
      })
    ).toBe(false)
  })

  it('bornes de la fenêtre : 1,5 s avant le gel jusqu’à sa fin', () => {
    const fin = Date.parse(GEL.ts)
    const debut = fin - GEL.blocageMs - 1500
    expect([debut - 1, debut, fin, fin + 1].map((h) => basculePendant(GEL, [h]))).toEqual([
      false,
      true,
      true,
      false
    ])
  })

  it('lit les heures dans le XML de Windows', () => {
    const xml =
      "<Event><System><EventID>25</EventID><TimeCreated SystemTime='2026-12-25T10:28:03.7530000Z'/></System></Event>"
    expect(heuresDesBascules(xml)).toEqual([RECONNEXION])
    expect(heuresDesBascules('')).toEqual([])
  })
})
