import { describe, expect, it } from 'vitest'
import { ligneDeGrow, ligneDeRendement, placerLesLignesDeFin } from './lignes-de-fin-de-tache'

const FIN =
  '📍 Maintenant\nTout est vert.\n\n⏳ Reste à faire\nRien.\n\n👉 Recommandé\nAucune suite.'
const cloture = (fait: string): string => `Corrigé.\n\n✅ Fait\n${fait}\n\n${FIN}`
const LIGNES = { grow: 'Grow — aucun ajout', rendement: 'Rendement — 4 min' }

describe('lignes de fin de tâche', () => {
  it('ferment « Fait » en poursuivant sa numérotation', () => {
    expect(placerLesLignesDeFin(cloture('1. Un.\n2. Deux.'), LIGNES)).toBe(
      cloture('1. Un.\n2. Deux.\n3. Grow — aucun ajout\n4. Rendement — 4 min')
    )
  })

  it('suivent des puces quand « Fait » n’est pas numéroté', () => {
    expect(placerLesLignesDeFin(cloture('- Un.'), LIGNES)).toBe(
      cloture('- Un.\n- Grow — aucun ajout\n- Rendement — 4 min')
    )
  })

  it('la ligne grow du modèle, écrite après la clôture, est ramenée dans « Fait »', () => {
    const rendu = placerLesLignesDeFin(
      `${cloture('1. Un.')}\n\n**Grow** — ajout : un test · preuve : code 0`,
      LIGNES
    )
    expect(rendu.trimEnd()).toBe(
      cloture('1. Un.\n2. **Grow** — ajout : un test · preuve : code 0\n3. Rendement — 4 min')
    )
  })

  it('rejouées, ne se doublent pas', () => {
    const une = placerLesLignesDeFin(cloture('1. Un.'), LIGNES)
    expect(placerLesLignesDeFin(une, LIGNES)).toBe(une)
  })

  it('laissent intact un texte sans clôture, une clôture vide, un exemple de code', () => {
    for (const texte of ['Bonjour.', cloture(''), `\`\`\`\n${cloture('1. Un.')}\n\`\`\``])
      expect(placerLesLignesDeFin(texte, LIGNES)).toBe(texte)
  })

  it('une phrase qui parle de grow reste où elle est', () => {
    const texte = cloture('1. Grow : la skill range sa ligne ici.')
    expect(placerLesLignesDeFin(texte, LIGNES)).toContain(
      '1. Grow : la skill range sa ligne ici.\n2.'
    )
  })

  it('disent la durée et ce qui est à surveiller', () => {
    const base = { minutes: 12.4, contexte: 1000 }
    expect(ligneDeRendement(base)).toBe('Rendement — 12 min')
    expect(ligneDeRendement({ ...base, minutes: 0.2 })).toBe('Rendement — moins d’une minute')
    expect(ligneDeRendement({ minutes: 45, contexte: 400_000 })).toBe(
      'Rendement — 45 min · à surveiller : plus de 30 min, fil très long, chaque tour le relit'
    )
  })

  // « Ne me reparle plus jamais de ça » (2026-12-29) : l'app écrivait encore un montant à chaque réponse.
  it('une ligne à montant, recopiée d’une ancienne réponse, est remplacée par celle du tour', () => {
    for (const ancienne of [
      '1,62 $ · 4 min',
      'coût non mesuré · 4 min',
      '512,00 $ hors exécution lancée · 9 min'
    ])
      expect(placerLesLignesDeFin(cloture(`1. Un.\n2. Rendement — ${ancienne}`), LIGNES)).toBe(
        cloture('1. Un.\n2. Grow — aucun ajout\n3. Rendement — 4 min')
      )
  })

  it('ajoute ce qu’un passage a fait en coulisses', () => {
    const base = { minutes: 12.4, contexte: 1000 }
    expect(ligneDeRendement(base, 'levier posé : résumé')).toBe(
      'Rendement — 12 min · en coulisses : levier posé : résumé'
    )
  })

  it('grow : ajout court, aucun ajout, ou pas de ligne', () => {
    expect(ligneDeGrow('un test\n rejouable')).toBe('Grow — ajout : un test rejouable')
    expect(ligneDeGrow('aucun : tout existe')).toBe('Grow — aucun ajout')
    expect(ligneDeGrow(undefined)).toBeUndefined()
    expect(ligneDeGrow('mot '.repeat(100))!.length).toBeLessThan(180)
  })
})
