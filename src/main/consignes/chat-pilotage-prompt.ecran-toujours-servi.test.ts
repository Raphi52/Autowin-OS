import { describe, expect, it } from 'vitest'
import { jouerLePilote } from '../chat/banc-du-pilote.test-helpers'
import { chargerSkillPourLeModele } from '../commands/skill-charger-command'
import {
  SKILL_BUREAU_CACHE,
  blocVisuelDuTour,
  blocsSystemeEcran,
  tourTouchantAuVisuel
} from './chat-pilotage-prompt'

/**
 * DEFAUT VECU (tour ac1d0434-51c7-4dee-adf9-a8cb0a8e41f8, 2026-09-26).
 *
 * Saisie ts 1790393862643 : « envoi un message teams a leslie pour lui dire ou cest rangé ». Aucun
 * mot visuel : le bloc qui portait « ECRAN DE L'UTILISATEUR = SON ESPACE » et « ORDRE : d'abord le
 * bureau cache » n'a pas ete servi (blocs systeme [constitution, pilotage, style, projectContext],
 * prompt-observability/conv-835.jsonl). Le chat a lance `Start-Process "msteams:/l/chat/..."` sur
 * l'ecran reel ; saisie ts 1790394004769 : « t'aurais du le faire en hdesk ».
 *
 * fix-ok: REGLES_ECRAN_UTILISATEUR n'etait servi que si tourTouchantAuVisuel(message) (chat-pilotage-prompt.ts, blocsSystemeEcran) ; defaut reinjecte le 2026-09-26 = 3 tests rouges (« expected '' to contain 'ECRAN DE L'UTILISATEUR = SON ESPACE' »), retire = 7/7 verts
 */
const MESSAGE_DU_TOUR = 'envoi un message teams a leslie pour lui dire ou cest rangé'

/** Les gestes détaillés, tels que `skill_charger` les rend au modèle. */
const gestes = (): string => chargerSkillPourLeModele({ nom: SKILL_BUREAU_CACHE }).procedure

describe("regles de l'ecran de l'utilisateur servies a chaque tour (conv-835)", () => {
  it('le message du tour ne porte aucun mot visuel : la regle ne pouvait pas dependre de lui', () => {
    expect(tourTouchantAuVisuel(MESSAGE_DU_TOUR)).toBe(false)
  })

  // Le nom du bureau (« chat-<id du fil> ») a quitté ce bloc (revue 2026-11-06, doublon) : les
  // outils `bureau_cache_*` le fixent eux-mêmes, et un tour visuel reçoit l'identifiant réel du fil.
  it('sert quand meme le bloc ecran, et dit que les outils fixent le bureau du fil', () => {
    const blocs = blocsSystemeEcran()
    const [ecran] = blocs
    expect(ecran.name).toBe('ecranUtilisateur')
    expect(ecran.text).toContain("ECRAN DE L'UTILISATEUR = SON ESPACE")
    expect(ecran.text).toContain("ORDRE : d'abord le bureau cache")
    expect(ecran.text).toContain('le fil et ton identifiant de bureau sont fixes pour toi')
    // Plus de bloc visuel dans le système : il dépendait du message (voir blocVisuelDuTour).
    expect(blocs).toHaveLength(1)
  })

  it('reste identique pour tous les fils : le prefixe systeme reste cachable', () => {
    const [a] = blocsSystemeEcran()
    const [b] = blocsSystemeEcran()
    expect(a.text).toBe(b.text)
    const visuel = blocVisuelDuTour({
      dernierMessage: 'regarde la fenêtre',
      imageJointe: false,
      conversationId: 'conv-835',
      dejaDansLaSession: false
    })
    expect(visuel.texte).toContain('-Id chat-conv-835')
  })

  it("dit qu'un lien de protocole ou une app deja ouverte agit sur SON ecran, et qu'il faut demander", () => {
    const [ecran] = blocsSystemeEcran()
    expect(ecran.text).toContain('msteams:')
    expect(ecran.text).toContain('Start-Process')
    // La voie cachee de ces applications est un geste : elle se charge, l'interdit reste servi.
    expect(ecran.text).toContain(`\`skill_charger\` (${SKILL_BUREAU_CACHE})`)
    expect(gestes()).toContain('--user-data-dir')
    expect(ecran.text).toContain("DEMANDE-lui avant d'ouvrir")
    // « t'en servir » : la regle couvre aussi le fait d'UTILISER une app a sa place, pas seulement l'observer.
    expect(ecran.text).toContain("t'en servir a sa place")
  })

  it('nomme le profil Teams du bureau cache sans figer son etat de connexion', () => {
    // Juge de la reparation 5 : « Ce profil n'est PAS connecte a son compte » devient
    // faux des que l'utilisateur s'y connecte, et le profil edge-teams n'etait pas nomme.
    // fix-ok: REGLES_ECRAN_UTILISATEUR (chat-pilotage-prompt.ts, tour ac1d0434-51c7-4dee-adf9-a8cb0a8e41f8) figeait « n'est PAS connecte » sans nommer edge-teams ; ce test rejoue sur bc9b13d9^ le 2026-09-26 = rouge (1/8, « to contain 'autowin-hdesk\\edge-teams' »), sur bc9b13d9 = vert
    expect(gestes()).toContain('autowin-hdesk\\edge-teams')
    expect(gestes()).toMatch(/connexion change : ne la\s+suppose pas, lis la capture/u)
    expect(gestes()).not.toMatch(/n'est PAS connect/u)
  })

  it('garde les regles de travail visuel conditionnelles', () => {
    const visuel = blocVisuelDuTour({
      dernierMessage: 'le bouton de la sidebar est mal aligné',
      imageJointe: false,
      conversationId: 'conv-835',
      dejaDansLaSession: false
    })
    expect(visuel.texte).toContain('PREUVE VISUELLE FRONT')
    const avecImage = blocVisuelDuTour({
      dernierMessage: 'et ça ?',
      imageJointe: true,
      conversationId: 'conv-835',
      dejaDansLaSession: false
    })
    expect(avecImage.texte).toContain('skills/look/SKILL.md')
  })

  /**
   * Preuve sur le CHEMIN REEL : le texte systeme que `AgentPilot.chat()` remet au modele pour le
   * message du tour ac1d0434 contient la regle.
   */
  it('le prompt systeme reellement remis au modele porte la regle pour ce message', async () => {
    const { envois, systemes } = await jouerLePilote({ demande: MESSAGE_DU_TOUR, appels: [] })
    const [ecran] = blocsSystemeEcran()
    expect(systemes[0]).toContain(ecran.text)
    // Et toujours pas le bloc de travail visuel : le message n'y touche pas.
    expect(systemes[0]).not.toContain('PREUVE VISUELLE FRONT')
    expect(envois[0]).not.toContain('PREUVE VISUELLE FRONT')
  })

  it('un message visuel recoit les regles visuelles dans le message, le systeme ne change pas', async () => {
    const sansMotVisuel = await jouerLePilote({ demande: MESSAGE_DU_TOUR, appels: [] })
    const visuel = await jouerLePilote({ demande: 'le bouton est mal aligné', appels: [] })
    expect(visuel.envois[0]).toContain('PREUVE VISUELLE FRONT')
    expect(visuel.systemes[0]).toBe(sansMotVisuel.systemes[0])
  })
})
