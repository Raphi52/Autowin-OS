import { describe, expect, it } from 'vitest'
import {
  objectionsDuJuge,
  verdictAvecObjectionsPortees,
  verdictPanelValide
} from './objections-juge'

/*
 * conv-116, run-dfe7d8687d6c-1 (2026-10-11), réparations 5 et 6 : le juge rend « VALIDE / SCORE: 88 »
 * avec des puces toutes étiquetées OK, puis la liste « Sources : » que l'outil de recherche web lui
 * impose en fin de réponse. Le contrôle final a refusé avec « Promis mais pas fait : « Objection du
 * juge : [impots.gouv.fr — …](https://…) », … » : les trois LIENS étaient lus comme des objections
 * non étiquetées, donc bloquantes, et retournaient le VALIDE en DEFAUT.
 *
 * fix-ok: conv-116 run-dfe7d8687d6c-1 réparation 6 — les retouches de CE fichier ne sont pas des
 * essais à l'aveugle : il a été écrit rouge (4 échecs sur 6 sous l'ancien objections-juge.ts, les
 * 3 liens rendus comme objections), puis seulement remis en forme pour eslint prettier/prettier
 * (5 avertissements lignes 2, 13, 25, 42, 46, puis 0). La cause corrigée vit dans
 * objections-juge.ts (AUTRE_SECTION ne fermait la section que sur un titre en majuscules).
 */
const LIENS = [
  'Sources :',
  "- [impots.gouv.fr — plus ou moins-values sur cessions d'actifs numériques](https://www.impots.gouv.fr/particulier/questions/comment-declarer-les-plus-ou-moins-values-sur-cessions-dactifs-numeriques)",
  "- [Bitvavo — frais de trading (centre d'aide)](https://support.bitvavo.com/hc/en/articles/4405175148689)",
  '- [Bitvavo — palier au-delà de 25 M€](https://bitvavo.com/en/blog/new-maker-taker-fees)'
]

const VALIDE_AVEC_SOURCES = [
  'VALIDE',
  '',
  'SCORE: 88',
  '',
  'OBJECTIONS:',
  '- OK: objection précédente sur le contrôle 6, corrigée.',
  "- OK: hors run — la correction n'est pas en service.",
  '',
  ...LIENS
].join('\n')

describe('la liste « Sources » du juge ferme la section OBJECTIONS', () => {
  it('un VALIDE suivi de ses sources reste un VALIDE', () => {
    expect(objectionsDuJuge(VALIDE_AVEC_SOURCES)).toEqual([])
    expect(verdictAvecObjectionsPortees(VALIDE_AVEC_SOURCES)).toBe(VALIDE_AVEC_SOURCES)
  })

  it('jumeau : une vraie réserve MINEUR avant les sources bloque toujours, seule', () => {
    const texte = VALIDE_AVEC_SOURCES.replace(
      '- OK: hors run',
      '- MINEUR: le contrôle 6 est marqué OK sans mesure.\n- OK: hors run'
    )
    expect(objectionsDuJuge(texte)).toEqual(['le contrôle 6 est marqué OK sans mesure.'])
    expect(verdictAvecObjectionsPortees(texte)).toMatch(
      /^DEFAUT: objections du juge non levées \(1\)/
    )
  })

  it('jumeau : une puce qui PARLE de sources reste une objection', () => {
    const texte = ['VALIDE', 'OBJECTIONS:', '- MINEUR: Sources : la page citée répond 403.'].join(
      '\n'
    )
    expect(objectionsDuJuge(texte)).toEqual(['Sources : la page citée répond 403.'])
  })

  it('jumeau : une ligne « Sources : » en retrait de suite de puce ne ferme pas la section', () => {
    const texte = [
      'VALIDE',
      'OBJECTIONS:',
      '- OK: grille relue.',
      '    Sources :',
      '- MINEUR: palier à 0,18 % non confirmé.'
    ].join('\n')
    expect(objectionsDuJuge(texte)).toEqual(['palier à 0,18 % non confirmé.'])
  })

  it('les variantes Markdown du titre ferment aussi la section', () => {
    for (const titre of ['Sources:', '**Sources :**', '**Sources** :', '## Sources', 'Source :']) {
      const texte = ['VALIDE', 'OBJECTIONS:', '- OK: vu.', titre, LIENS[1]].join('\n')
      expect(objectionsDuJuge(texte), titre).toEqual([])
    }
  })

  it('un panel ne recopie pas les liens de ses membres comme des réserves', () => {
    const agrege = verdictPanelValide([{ text: VALIDE_AVEC_SOURCES, ok: true }])
    expect(agrege).not.toMatch(/https:\/\//)
    expect(verdictAvecObjectionsPortees(agrege)).toBe(agrege)
  })
})
