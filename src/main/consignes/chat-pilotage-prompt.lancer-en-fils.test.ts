import { describe, expect, it } from 'vitest'
import { SKILL_MISE_EN_FORME, buildChatPilotagePrompt } from './chat-pilotage-prompt'
import { CATALOG } from '../commands/commands'
import { chargerSkillPourLeModele } from '../commands/skill-charger-command'
import { CONSIGNE_BLOC_FILS, FORME_FILS, lireBlocFils } from '../../shared/lancer-en-fils'

/**
 * UNE CAPACITÉ QUE LE PROMPT NE NOMME PAS RESTE MORTE (même règle que la fence mermaid). La carte
 * « Lancer en N fils » ne s'affiche que si l'agent écrit un bloc ```aw-fils. Sans ce
 * paragraphe, aucun agent ne l'écrirait jamais, et un message à deux tâches resterait traité en série.
 */
describe('contrat « Lancer en N fils » dans la consigne du chat', () => {
  const prompt = buildChatPilotagePrompt(CATALOG)
  // Le FORMAT ne sert que sur demande de l'utilisateur : il se charge, la consigne garde le QUAND et
  // la route. Même exigence qu'avant, portée par le texte que `skill_charger` rend vraiment.
  const detail = chargerSkillPourLeModele({ nom: SKILL_MISE_EN_FORME }).procedure

  it('nomme la fence, la route vers son format et quand l’écrire', () => {
    expect(prompt).toContain('```' + FORME_FILS)
    expect(prompt).toMatch(/bloc aw-\* \(aw-fils compris\)[^\n]*`skill_charger` \(mise-en-forme\)/u)
    expect(detail).toContain(CONSIGNE_BLOC_FILS)
    expect(detail).toContain('"fichiers"')
    expect(prompt).not.toContain('"fichiers"')
    // Les cas où il ne faut PAS proposer, sinon la carte découpe des étapes liées.
    expect(prompt).toMatch(/questions seules/u)
    expect(prompt).toMatch(/dépend du résultat/u)
  })

  /*
   * PLUS D'ÉTAPE DE VALIDATION (2026-10-27 : « je ne veux plu avoir cette etape de
   * validation », sur la capture de la carte « 2 tâches dans ton message »). Plusieurs tâches se
   * font à la suite dans le tour ; la carte ne sert que si l'utilisateur demande lui-même des fils.
   * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : remettre « ne commence AUCUNE », ou faire rendre la carte
   * à l'agent dès deux tâches.
   */
  it('fait plusieurs tâches à la suite, sans arrêter le tour sur une carte à valider', () => {
    expect(prompt).toMatch(/au moins DEUX tâches d'ACTION/u)
    expect(prompt).toMatch(/fais-les TOUTES dans ce tour, l'une après l'autre/u)
    expect(prompt).toMatch(/sans carte ni demande d'accord/u)
    expect(prompt).toMatch(/ne se rend QUE si l'utilisateur demande LUI-MÊME/u)
    expect(prompt).toMatch(/Jamais de bloc de ta propre initiative : ni pour plusieurs tâches/u)
    expect(prompt).not.toMatch(/ne commence AUCUNE/u)
  })

  /*
   * fix-ok: faire « à la suite » ne vaut que pour des tâches liées ou déjà localisées :
   * sans cette règle, « fais-les toutes » l'emportait sur le plan de lots : voir le test de
   * `chat-pilotage-prompt.plan-de-lots.test.ts`.
   */
  it('renvoie au plan de lots les tâches indépendantes', () => {
    expect(prompt).toMatch(/lance-les en parallèle avec `plan_de_lots` quand cet outil existe/u)
    expect(prompt).toMatch(/il part sans carte ni clic/u)
  })

  /*
   * Essai réel du 2026-10-25 (instance de test) : sans cette phrase, l'agent a LU le
   * fichier joint et recopié dans chaque `demande` son contenu ET son chemin temporaire
   * (`autowin-os-attachments-…`), qui est effacé à la fin de son tour (`providers/claude.ts`,
   * `cleanup`). La branche reçoit pourtant les pièces jointes du message (`pieces-jointes-durables.ts`).
   */
  it('dit que les pièces jointes suivent chaque fil : ni contenu ni chemin recopiés', () => {
    expect(detail).toMatch(/pièces jointes du message suivent chaque fil/u)
    expect(detail).toMatch(/ni leur chemin temporaire/u)
  })

  it('l’exemple donné au modèle est un bloc que la carte sait lire', () => {
    const exemple = /```aw-fils (\{.*?\})\s*—/su.exec(detail)?.[1]
    expect(exemple).toBeDefined()
    expect(lireBlocFils(exemple!)).not.toHaveProperty('erreur')
  })

  // « Lance-les en parallèle » signifiait à la fois un plan (sans clic) et la carte (avec clic).
  it('« en parallèle » ne désigne que le plan, jamais la carte', () => {
    const carte = prompt.slice(prompt.indexOf('Le bloc ```' + FORME_FILS))
    expect(carte.slice(0, carte.indexOf('\n'))).not.toMatch(/en parallèle/u)
  })
})
