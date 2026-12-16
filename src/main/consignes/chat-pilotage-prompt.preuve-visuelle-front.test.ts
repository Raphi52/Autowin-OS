import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { chargerSkillPourLeModele } from '../commands/skill-charger-command'
import { COMMANDES_DE_CAPTURE } from '../chat/chat-turn-messages'
import { REGLES_VISUELLES, SKILL_BUREAU_CACHE } from './chat-pilotage-prompt'

/**
 * DEFAUT VECU : l'utilisateur a demande de VOIR la capture qui sert a valider une modif
 * front. Le canal a ete cable (agent-pilot republie les pieces jointes image en artefact), mais
 * RIEN dans le prompt n'obligeait a observer avant de dire « valide » — donc aucune image n'arrivait
 * jamais, canal ou pas. Le tuyau sans l'obligation ne montre rien.
 */
describe('preuve visuelle des modifications front', () => {
  it('impose une capture LUE et MONTREE avant tout verdict sur une modification visible', () => {
    const prompt = REGLES_VISUELLES
    expect(prompt).toContain('PREUVE VISUELLE FRONT')
    // La règle ordonnait `desktop_observe`, que le code refuse par défaut (`refusEcranReel`) : elle
    // nomme désormais les captures hors écran, que le contrôle de preuve compte (COMMANDES_DE_CAPTURE).
    for (const capture of ['navigateur_capture', 'bureau_cache_observer']) {
      expect(prompt).toContain(capture)
      expect(COMMANDES_DE_CAPTURE.has(capture)).toBe(true)
    }
    expect(prompt).toContain('ui-capture.mjs --code-dev')
    expect(prompt).not.toContain('desktop_observe')
    expect(prompt).toContain('avant de dire « fait »')
    expect(prompt).toContain('nomme dans ta clôture ce que la capture MONTRE')
  })

  /**
   * DEFAUT VECU (conv-400, 12/12/2026) : une icône d'onglet a été « vérifiée » sur un `next dev` lancé
   * par l'agent, et l'utilisateur renvoyé à Ctrl+Maj+R. Il ouvrait un `next start` et une pile Docker
   * compilés AVANT le changement : seuls une recompilation et une relance pouvaient le lui montrer.
   * La règle exigeait le bon ÉTAT de l'écran, rien sur la bonne INSTANCE, et aucun outil ne la nommait.
   */
  it('exige la preuve sur l INSTANCE que l utilisateur ouvre, outil compris, sans conseil de rechargement', () => {
    expect(REGLES_VISUELLES).toContain("sur l'INSTANCE qu'il ouvre")
    // Même fil, tour suivant : vérifié dans Chrome, alors que l'onglet était celui du navigateur intégré.
    expect(REGLES_VISUELLES).toContain("le navigateur intégré d'Autowin n'est pas Chrome")
    expect(REGLES_VISUELLES).toContain('`node scripts/instances-servies.mjs <dépôt>`')
    expect(REGLES_VISUELLES).toContain('recompilée PUIS relancée')
    expect(REGLES_VISUELLES).toContain('ne lui conseille jamais de recharger sa page à la place')
  })

  it('l outil cité par la règle existe dans le dépôt Autowin', () => {
    expect(
      existsSync(path.join(__dirname, '..', '..', '..', 'scripts', 'instances-servies.mjs'))
    ).toBe(true)
  })

  /**
   * DEFAUT VECU (18/11/2026) : la liste des thèmes d'une app WebView2 a été « testée » par
   * `hdesk-act.ps1 -X -Y -Touches "28,0D"` — clic, flèche bas, Entrée d'un seul geste : la liste
   * s'ouvre et se referme avant la capture. Ses lignes (texte clair sur blanc) étaient illisibles,
   * et l'utilisateur l'a découvert seul. Le modèle de geste injecté collait justement clic et touches.
   */
  it('exige la liste ou le menu OUVERT, et n enseigne plus clic + flèches d un seul geste', () => {
    expect(REGLES_VISUELLES).toContain('se capture OUVERT (clic seul, puis capture)')
    const gestes = chargerSkillPourLeModele({ nom: SKILL_BUREAU_CACHE }).procedure
    const modeleDeClic = gestes.match(/hdesk-act\.ps1 -InstanceId <id> -X <x> -Y <y>[^`]*`/)
    expect(modeleDeClic?.[0]).toBeDefined()
    expect(modeleDeClic?.[0]).not.toContain('-Touches')
    expect(gestes).toContain('`-SansClic -Touches "28x15,0D"`')
  })
})
