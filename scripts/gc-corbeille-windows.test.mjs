import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { accordDonne, lireFicheDeCorbeille, passe } from './gc-corbeille-windows.mjs'

/*
 * Une corbeille de Windows factice : fiches `$I…` au format version 2 (celui lu sur le poste le
 * 10/12/2026 : `D:\tmp\vert.log`, 918 octets) et contenus `$R…`, fichier ou dossier.
 */
const MAINTENANT = Date.UTC(2026, 11, 10, 8)
const JOUR = 86_400_000

let corbeille

/** Une fiche `$I` version 2 : version, taille, date FILETIME, longueur, chemin UTF-16 terminé par \0. */
function ficheV2(original, taille, supprimeLeMs) {
  const chemin = Buffer.from(`${original}\0`, 'utf16le')
  const octets = Buffer.alloc(28 + chemin.length)
  octets.writeBigInt64LE(2n, 0)
  octets.writeBigInt64LE(BigInt(taille), 8)
  octets.writeBigInt64LE((BigInt(supprimeLeMs) + 11_644_473_600_000n) * 10_000n, 16)
  octets.writeInt32LE(original.length + 1, 24)
  chemin.copy(octets, 28)
  return octets
}

function jete(suffixe, original, taille, ageJours, { dossier = false } = {}) {
  writeFileSync(
    join(corbeille, `$I${suffixe}`),
    ficheV2(original, taille, MAINTENANT - ageJours * JOUR)
  )
  const contenu = join(corbeille, `$R${suffixe}`)
  if (dossier) {
    mkdirSync(join(contenu, 'sous'), { recursive: true })
    writeFileSync(join(contenu, 'sous', 'a.txt'), 'x'.repeat(taille))
  } else writeFileSync(contenu, 'x'.repeat(taille))
  return contenu
}

beforeEach(() => {
  corbeille = mkdtempSync(join(tmpdir(), 'autowin-gc-corbeille-windows-'))
})

describe('lireFicheDeCorbeille', () => {
  it('lit une fiche version 2 réelle (relevée sur le poste) et refuse une forme inconnue', () => {
    // Octets de `$I00H6VE.log`, D:\$Recycle.Bin, 10/12/2026.
    const reelle = Buffer.from(
      '02000000000000009603000000000000308013c17882dd01100000004400' +
        '3a005c0074006d0070005c0076006500720074002e006c006f0067000000',
      'hex'
    )
    expect(lireFicheDeCorbeille(reelle)).toEqual({
      original: 'D:\\tmp\\vert.log',
      taille: 918,
      supprimeLeMs: expect.any(Number)
    })
    expect(new Date(lireFicheDeCorbeille(reelle).supprimeLeMs).getUTCFullYear()).toBe(2026)
    expect(lireFicheDeCorbeille(Buffer.from('pas une fiche du tout, vraiment pas'))).toBeNull()
  })
})

describe('passe', () => {
  it('pèse par âge sans rien toucher', () => {
    const vieux = jete('AAA111.zip', 'C:\\Users\\u\\Downloads\\gros.zip', 50, 45)
    const recent = jete('BBB222.txt', 'C:\\notes.txt', 5, 3)

    const bilan = passe({ dossiers: [corbeille], maintenant: MAINTENANT, jours: 30 })

    expect(bilan.corbeilles[0]).toMatchObject({
      elements: 2,
      taille: 55,
      anciens: 1,
      tailleAncienne: 50
    })
    expect(bilan.corbeilles[0].plusGros).toEqual([
      { original: 'C:\\Users\\u\\Downloads\\gros.zip', taille: 50, supprimeLe: '2026-10-26' }
    ])
    expect([existsSync(vieux), existsSync(recent)]).toEqual([true, true])
  })

  it('vide seulement ce qui a été jeté il y a plus de 30 jours, dossier compris, journal avant chaque geste', () => {
    const vieuxDossier = jete('CCC333', 'D:\\projet\\ancien', 40, 60, { dossier: true })
    const vieuxFichier = jete('DDD444.log', 'D:\\tmp\\a.log', 7, 31)
    const recent = jete('EEE555.log', 'D:\\tmp\\b.log', 7, 29)
    const journal = []

    const bilan = passe({
      dossiers: [corbeille],
      maintenant: MAINTENANT,
      jours: 30,
      vider: true,
      journal: (l) => journal.push(l)
    })

    expect(existsSync(vieuxDossier)).toBe(false)
    expect(existsSync(join(corbeille, '$ICCC333'))).toBe(false)
    expect(existsSync(vieuxFichier)).toBe(false)
    expect(existsSync(recent)).toBe(true)
    expect(existsSync(join(corbeille, '$IEEE555.log'))).toBe(true)
    expect(bilan.libere).toBe(47)
    expect(journal.map((l) => l.original).sort()).toEqual(['D:\\projet\\ancien', 'D:\\tmp\\a.log'])
  })

  it('un contenu qui refuse de partir garde sa fiche, et le bilan le dit', () => {
    jete('FFF666.exe', 'C:\\outil.exe', 9, 90)

    const bilan = passe({
      dossiers: [corbeille],
      maintenant: MAINTENANT,
      jours: 30,
      vider: true,
      supprimer: () => {
        throw Object.assign(new Error('occupé'), { code: 'EBUSY' })
      }
    })

    expect(bilan.echecs).toEqual([{ original: 'C:\\outil.exe', motif: 'EBUSY' }])
    expect(existsSync(join(corbeille, '$IFFF666.exe'))).toBe(true)
  })

  it('une fiche illisible est comptée, jamais supprimée', () => {
    writeFileSync(join(corbeille, '$IZZZ999'), 'abîmée')
    writeFileSync(join(corbeille, '$RZZZ999'), 'contenu')

    const bilan = passe({ dossiers: [corbeille], maintenant: MAINTENANT, jours: 30, vider: true })

    expect(bilan.corbeilles[0].illisibles).toBe(1)
    expect(existsSync(join(corbeille, '$RZZZ999'))).toBe(true)
  })
})

describe('accordDonne', () => {
  it('seul {"enabled": true} vaut accord', () => {
    const accord = join(corbeille, 'accord.json')
    expect(accordDonne(accord)).toBe(false)
    writeFileSync(accord, '{"enabled": "true"}')
    expect(accordDonne(accord)).toBe(false)
    writeFileSync(accord, '\uFEFF{"enabled": true}')
    expect(accordDonne(accord)).toBe(true)
    expect(readFileSync(accord, 'utf8')).toContain('enabled')
  })
})
