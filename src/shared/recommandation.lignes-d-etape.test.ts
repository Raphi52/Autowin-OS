import { describe, expect, it } from 'vitest'
import { lireRecommandation, retirerLignePromptSuivant } from './recommandation'

/**
 * LES LIGNES QU'UNE ÉTAPE ÉCRIT POUR L'APP NE S'AFFICHENT PAS.
 *
 * Vécu le 25/12/2026 : le compte rendu d'un travail livré finissait à l'écran par
 * `AUTOWIN_PARI_V1: {"confiance":0.95,…}`, dans dix fils. Le filtre commun de l'affichage ne
 * connaissait que les lignes du chat (`PROMPT`, `FIN`, `BESOIN`).
 */
const PARI =
  'AUTOWIN_PARI_V1: {"confiance":0.95,"refutateur":"node --test relancé sur accueil.txt sort avec un code non nul, ou git diff montre autre chose que -AVANT/+APRES"}'
const LECON =
  'AUTOWIN_LESSON_V1: {"outcome":"failure","title":"Échec déjà déclaré","body":"Tentative: remplacer un mot.","type":"lesson","scope":"project","tags":["preuve"],"confidence":"medium"}'

describe('lignes techniques d’une étape', () => {
  it('le compte rendu réel perd ces lignes et garde tout le reste', () => {
    const texte = `- Question : aucune\n\n${PARI}\n${LECON}\n\nCommit local créé.`
    const visible = retirerLignePromptSuivant(texte)
    expect(visible).not.toContain('AUTOWIN_')
    expect(visible).toContain('- Question : aucune')
    expect(visible).toContain('Commit local créé.')
  })

  it('un guillemet ou un accent grave non refermé dans la ligne ne la rend pas visible, ni la suite', () => {
    for (const ouvert of [
      '« jamais fermé',
      '`jamais fermé',
      "l'agent dit 'jamais fermé",
      '<pre>'
    ]) {
      const ligne = `AUTOWIN_PARI_V1: {"confiance":0.9,"refutateur":"${ouvert}"}`
      const suite = '👉 Recommandé\nLance le lot 3.\nAUTOWIN_PROMPT_V1: [80] Lance le lot 3.'
      const texte = `Fini.\n${ligne}\n${suite}`
      expect(retirerLignePromptSuivant(texte)).toBe('Fini.\n👉 Recommandé\nLance le lot 3.')
      expect(lireRecommandation(texte).lignesPrompt).toEqual(['[80] Lance le lot 3.'])
    }
  })

  it('la ligne en cours d’écriture ne clignote pas', () => {
    for (const debut of [
      'AUTOWIN_PAR',
      'AUTOWIN_PARI_V1',
      'AUTOWIN_LES',
      'AUTOWIN_LESSON_V1: {"out'
    ])
      expect(retirerLignePromptSuivant(`Texte\n${debut}`)).toBe('Texte')
  })

  it('un exemple cité ou une mention dans une phrase reste lisible', () => {
    for (const cite of [
      `\`\`\`\n${PARI}\n\`\`\``,
      `    ${LECON}`,
      `> ${PARI}`,
      'La ligne AUTOWIN_PARI_V1: sert à mesurer.'
    ])
      expect(retirerLignePromptSuivant(cite)).toBe(cite)
  })
})
