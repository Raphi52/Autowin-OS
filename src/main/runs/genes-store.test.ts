import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import {
  CAP_GENES_PAR_FIL,
  dernieresGenes,
  genesStorePath,
  oublierGenes,
  signalerGene
} from './genes-store'

let base = ''
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'genes-'))
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00.000Z') })
})
afterEach(async () => {
  vi.useRealTimers()
  await attendreFichier(genesStorePath(base))
  rmSync(base, { recursive: true, force: true })
})
const avancer = (ms: number): void => void vi.setSystemTime(Date.now() + ms)
const textes = (): string[] => dernieresGenes(100, base).map((g) => g.gene)

describe('signaler une gêne', () => {
  it('garde la phrase avec son fil et sa date', () => {
    signalerGene('conv-1', 'Le refus de grow_bilan ne dit pas quoi écrire', base)
    expect(dernieresGenes(5, base)).toEqual([
      {
        gene: 'Le refus de grow_bilan ne dit pas quoi écrire',
        conversationId: 'conv-1',
        derniereFois: '2026-12-24T10:00:00.000Z'
      }
    ])
  })

  it.each([
    ['absente', undefined],
    ['vide', ''],
    ['espaces et retours à la ligne', ' \n\t \r\n'],
    ['un nombre', 42],
    ['une liste', ['une phrase']],
    ['un objet', { gene: 'une phrase' }],
    ['null', null]
  ])('refuse une gêne %s, nomme l’argument, donne un exemple et n’écrit rien', (_nom, gene) => {
    expect(() => signalerGene('conv-1', gene, base)).toThrow(/`gene`.*ex\. «/u)
    expect(textes()).toEqual([])
  })

  it('accepte 200 caractères, bords retirés ; en refuse 201 avec la longueur reçue', () => {
    signalerGene('conv-1', `  ${'é'.repeat(200)}\n`, base)
    expect(textes()).toEqual(['é'.repeat(200)])
    expect(() => signalerGene('conv-1', 'a'.repeat(201), base)).toThrow(/201.*200/u)
    expect(() => signalerGene('conv-1', 'a'.repeat(1_000_000), base)).toThrow(/1000000.*200/u)
    expect(textes()).toHaveLength(1)
  })

  it('ramène les retours à la ligne à une espace avant de mesurer', () => {
    signalerGene('conv-1', `a\r\n\n  b`, base)
    expect(textes()).toEqual(['a b'])
    signalerGene('conv-1', `${'a'.repeat(100)}\n\n\n${'b'.repeat(99)}`, base)
    expect(textes()[0]).toHaveLength(200)
  })

  it('la même phrase dans le même fil reste une entrée, dont la date avance', () => {
    signalerGene('conv-1', 'lent', base)
    avancer(1000)
    signalerGene('conv-1', 'obscur', base)
    avancer(1000)
    signalerGene('conv-1', 'lent', base)
    expect(dernieresGenes(5, base).map((g) => [g.gene, g.derniereFois])).toEqual([
      ['lent', '2026-12-24T10:00:02.000Z'],
      ['obscur', '2026-12-24T10:00:01.000Z']
    ])
  })

  it('garde les 20 plus récentes d’un fil', () => {
    expect(CAP_GENES_PAR_FIL).toBe(20)
    for (let i = 1; i <= 21; i++) {
      signalerGene('conv-1', `gêne ${i}`, base)
      avancer(1)
    }
    expect(textes()).toHaveLength(20)
    expect(textes()[0]).toBe('gêne 21')
    expect(textes()).not.toContain('gêne 1')
  })

  it.each([undefined, '', '  '])('refuse sans fil (%j) et n’écrit rien', (fil) => {
    expect(() => signalerGene(fil, 'une phrase', base)).toThrow(/fil/u)
    expect(textes()).toEqual([])
  })
})

describe('relire et oublier', () => {
  it('rend les dernières, tous fils confondus, de la plus récente à la plus ancienne', () => {
    for (const [fil, gene] of [
      ['conv-1', 'a'],
      ['conv-2', 'b'],
      ['conv-1', 'c']
    ]) {
      signalerGene(fil, gene, base)
      avancer(1000)
    }
    expect(dernieresGenes(2, base).map((g) => g.gene)).toEqual(['c', 'b'])
  })

  it('oublie un fil supprimé sans toucher aux autres', () => {
    signalerGene('conv-1', 'a', base)
    signalerGene('conv-2', 'b', base)
    oublierGenes('conv-1', base)
    expect(textes()).toEqual(['b'])
  })

  it('un fichier abîmé vaut « rien de signalé », jamais une exception', () => {
    writeFileSync(genesStorePath(base), '{ pas du json', 'utf8')
    expect(textes()).toEqual([])
  })
})
