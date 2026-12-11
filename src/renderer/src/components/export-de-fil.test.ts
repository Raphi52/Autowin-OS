import { describe, expect, it } from 'vitest'
import { texteDeLExport, texteDeLImport, texteIndisponible } from './export-de-fil'

/* Ce que l'écran dit après l'export ou l'import d'un fil et de son plan de lots. */

describe('texteDeLExport', () => {
  it('dit où est le fichier, l’avancement, ce qui reste sur ce poste et un commit non poussé', () => {
    expect(
      texteDeLExport({
        ok: true,
        chemin: 'C:\\Docs\\Refonte.autowin-fil',
        fils: 19,
        plan: { titre: 'Refonte', lots: 35, faits: 15 },
        nonPublies: [
          { rang: 15, titre: 'a' },
          { rang: 20, titre: 'b' }
        ],
        commit: 'c0ffee00',
        nonPousse: true
      })
    ).toBe(
      'Exporté dans C:\\Docs\\Refonte.autowin-fil : 19 fil(s). Plan « Refonte » : 15 lots faits sur 35. ' +
        'Lots 15, 20 en cours : leur travail non publié reste sur ce poste, ils repartiront de leur fil chez ton collègue. ' +
        'Le commit c0ffee00 n’est sur aucun distant : pousse-le, sinon ton collègue n’aura pas le code.'
    )
  })

  it('se tait sur une annulation, et dit la raison d’un refus', () => {
    expect(texteDeLExport({ ok: false, raison: 'annulé' })).toBeUndefined()
    expect(texteDeLExport({ ok: false, raison: 'fil conv-9 inconnu.' })).toBe(
      'Export impossible : fil conv-9 inconnu.'
    )
  })
})

describe('texteDeLImport', () => {
  const base = {
    ok: true as const,
    depart: 'conv-7',
    fils: 3,
    poste: 'raphael',
    dossier: 'C:\\Depot'
  }

  it('dit d’où vient le fil, que le plan attend « Reprendre », et ce qu’il faut au code', () => {
    expect(
      texteDeLImport({ ...base, plan: { titre: 'Refonte', lots: 3, faits: 1 }, code: 'a-jour' })
    ).toBe(
      'Importé du poste de raphael : 3 fil(s). Plan « Refonte » (1 lots faits sur 3) en pause : clique « Reprendre » dans son tableau quand tu es prêt. ' +
        'Ton dossier C:\\Depot a déjà le code du plan.'
    )
    expect(texteDeLImport({ ...base, code: 'a-tirer' })).toContain(
      'fais un git pull dans C:\\Depot'
    )
    expect(texteDeLImport({ ...base, code: 'manquant', distant: '//srv/Depot.git' })).toContain(
      'tire-le depuis //srv/Depot.git'
    )
    expect(texteDeLImport({ ...base, code: 'manquant' })).toContain(
      'récupère-le avant de reprendre'
    )
    expect(texteDeLImport({ ...base, code: 'inconnu' })).toBe(
      'Importé du poste de raphael : 3 fil(s).'
    )
  })

  it('se tait sur une annulation, et nomme le redémarrage quand le pont manque', () => {
    expect(texteDeLImport({ ok: false, raison: 'annulé' })).toBeUndefined()
    expect(texteIndisponible('import')).toContain('redémarrer')
  })
})
