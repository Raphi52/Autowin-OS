import { describe, expect, it } from 'vitest'
import { lireVerdictJuge } from '../orchestration/orchestrator-contrats'
import {
  dodDuVerdict,
  objectionsDuJuge,
  objectionsNotees,
  verdictAvecObjectionsPortees
} from './objections-juge'

/*
 * Remarques réelles du juge (2026-11-24 et 2026-11-25), chemins raccourcis et noms propres au
 * projet retirés. Deux VALIDE notés 84 et 80 ont fini rouges sur ces seules puces : le juge les
 * écrit « OK: forme — » et dit lui-même qu'elles n'empêchent pas de livrer, mais le détecteur
 * d'effet lisait « le serveur les rend » et « le manque est signalé » comme des défauts.
 */
const ACCEPTABLE =
  "- OK: forme — Factures écrit à la main les classes de la cellule identité (`lm-identite`, sans avatar) au lieu de passer par le composant prévu. C'est acceptable : un article n'est ni un client, ni une entreprise, ni un dossier. Le manque est signalé au chef."
const SANS_EFFET_SUR_LA_CONCLUSION =
  "- OK: forme — il reste deux petites approximations, sans effet sur la conclusion. D'abord, une table sans clé primaire garde ses 200 premières lignes dans l'ordre où le serveur les rend, pas dans l'ordre d'une clé (`Copie.cs:347`). Ensuite, « aucune des 21 tables n'est lue par ces écrans » n'est pas tout à fait juste. Le lecteur des fiches lit 4 réglages dans `soc.Reglage`, une table remplie depuis `PARAMETRAGE`, qui fait partie des 21 (`ReprisesPhase1.cs:86`)."

const valide = (puce: string): string => `VALIDE\nSCORE: 84\nOBJECTIONS:\n${puce}`

describe('une remarque de forme que le juge dit acceptable avertit sans bloquer', () => {
  for (const [nom, puce] of [
    ['« C’est acceptable »', ACCEPTABLE],
    ['« sans effet sur la conclusion »', SANS_EFFET_SUR_LA_CONCLUSION]
  ] as const) {
    it(`${nom} : le VALIDE reste vert au contrôle final`, () => {
      expect(objectionsDuJuge(valide(puce))).toEqual([])
      // Aucune case laissée vide : rien n'est recopié en « Promis mais pas fait ».
      expect(dodDuVerdict(true, valide(puce)).filter((c) => !c.checked)).toEqual([])
      // Le lecteur réel du verdict, celui qui décide du vert.
      expect(lireVerdictJuge(verdictAvecObjectionsPortees(valide(puce)))).toBe(true)
    })

    it(`${nom} : la remarque reste notée, comme un avertissement`, () => {
      expect(objectionsNotees(valide(puce))).toHaveLength(1)
    })
  }
})

describe('jumeaux : sans acceptation explicite, ou hors d’un OK de forme, elle bloque toujours', () => {
  it('un OK: forme qui porte un effet, sans que le juge l’accepte : bloque', () => {
    expect(
      objectionsDuJuge(valide('- OK: forme — le titre rend conv-2 à la place de conv-1263.'))
    ).toHaveLength(1)
  })

  it('une acceptation niée (« pas acceptable », « pas du tout acceptable ») : bloque', () => {
    for (const puce of [
      "- OK: forme — le titre rend conv-2 à la place de conv-1263, ce n'est pas acceptable.",
      '- OK: forme — le titre rend conv-2 à la place de conv-1263 : pas du tout acceptable.'
    ]) {
      expect(objectionsDuJuge(valide(puce))).toHaveLength(1)
    }
  })

  it('« inacceptable » n’est pas une acceptation : bloque', () => {
    expect(
      objectionsDuJuge(valide('- OK: forme — le titre rend conv-2 : inacceptable.'))
    ).toHaveLength(1)
  })

  it('un effet hors de la conclusion (« sans effet sur le dépôt ») n’est pas une acceptation', () => {
    expect(
      objectionsDuJuge(
        valide(
          '- OK: forme — sans effet sur le dépôt, mais le titre rend conv-2 à la place de conv-1263.'
        )
      )
    ).toHaveLength(1)
  })

  it('un MINEUR dit acceptable reste un défaut à corriger : bloque', () => {
    expect(
      objectionsDuJuge(
        valide(
          '- MINEUR: le test ne vérifie qu’un seul cas. C’est acceptable pour comparer des variantes, mais le test est facile à contourner.'
        )
      )
    ).toHaveLength(1)
  })

  it('un MAJEUR dit acceptable : bloque', () => {
    expect(
      objectionsDuJuge(valide('- MAJEUR: la capture manque. C’est acceptable pour un brouillon.'))
    ).toHaveLength(1)
  })
})
