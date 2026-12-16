import { describe, expect, it } from 'vitest'
import { chargerSkillPourLeModele } from '../commands/skill-charger-command'
import {
  REGLES_VISUELLES,
  SKILL_MISE_EN_FORME,
  buildChatPilotagePrompt,
  tourTouchantAuVisuel
} from './chat-pilotage-prompt'

/**
 * UNE CAPACITE QUE LE PROMPT NE NOMME PAS RESTE MORTE (meme regle que mermaid). Le bloc ```threejs
 * est rendu en scene vivante depuis le 2026-10-16 (Bloc3D.tsx) ; sans ce paragraphe, un
 * /draft de planetes retomberait sur des dessins CSS — exactement ce que l'utilisateur refusait.
 *
 * Depuis le 2026-10-28, le paragraphe ne part qu'aux tours VISUELS (bloc conditionnel
 * REGLES_VISUELLES) : 1 000 caracteres de moins sur tout autre tour. Le mode d'emploi de la scene
 * (objets charges, isolement, apercu) se charge avec la fiche mise-en-forme : un tour visuel sans 3D ne
 * le paie plus. Ce fichier tient les trois bouts : la fence et sa route dans le bloc, le mode d'emploi
 * dans la fiche, et une demande de scene 3D qui ouvre bien ce bloc.
 */
describe('contrat des scenes 3D dans le chat', () => {
  const detail = chargerSkillPourLeModele({ nom: SKILL_MISE_EN_FORME }).procedure

  it('apprend la fence threejs, ses outils deja charges et son isolement', () => {
    expect(REGLES_VISUELLES).toContain('```threejs')
    expect(REGLES_VISUELLES).toContain(`\`skill_charger\` (${SKILL_MISE_EN_FORME})`)
    expect(detail).toContain('```threejs')
    expect(detail).toMatch(/AUCUN `import`/u)
    expect(detail).toContain('`OrbitControls`')
    expect(detail).toMatch(/SANS reseau/u)
  })

  it('demande de reprendre le vrai code d un rendu existant et de controler avant de montrer', () => {
    expect(REGLES_VISUELLES).toMatch(/REPRENDS son vrai code/u)
    expect(REGLES_VISUELLES).toMatch(/apercu obligatoire/u)
    expect(detail).toContain('node scripts/scene-3d-apercu.mjs <fichier>')
    expect(detail).toMatch(/code 0 exige/u)
  })

  it('ne part plus dans le corps servi a chaque tour', () => {
    const prompt = buildChatPilotagePrompt([])
    expect(prompt).not.toContain('SCENES 3D')
    expect(prompt).not.toContain('scene-3d-apercu')
  })

  it('une demande de scene en volume ouvre le bloc visuel', () => {
    for (const message of [
      'montre-moi la planète en 3D',
      'fais une scène three.js du décor',
      'une maquette 3D du fond d accueil',
      'refais la scene de l accueil'
    ]) {
      expect(tourTouchantAuVisuel(message)).toBe(true)
    }
  })
})
