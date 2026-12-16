import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chargerSkillPourLeModele } from '../commands/skill-charger-command'
import { CATALOG } from '../commands/commands'
import { REGLES_ECRAN_UTILISATEUR, SKILL_BUREAU_CACHE } from './chat-pilotage-prompt'

const gestes = (): string => chargerSkillPourLeModele({ nom: SKILL_BUREAU_CACHE }).procedure

// kaizen, tour c4e319ca-783f-4b49-9b87-971cd6392c8e, saisie ts 1790275899514
describe('prompt chat : pas de rendu de geste faisable', () => {
  it('contient la regle', () => {
    const src = readFileSync(join(__dirname, 'chat-pilotage-prompt.ts'), 'utf8')
    expect(src).toContain("NE REND JAMAIS A L'UTILISATEUR UN GESTE QUE TES OUTILS PEUVENT FAIRE")
  })

  // kaizen conv-2257 (01/12/2026) : « connecte-toi avec le compte qui l'a reçu » rendu à l'utilisateur.
  // Cause : « Jamais de saisie de mot de passe : l'utilisateur se connecte lui-meme » rendait TOUTE
  // connexion, même sans mot de passe (lien envoyé par mail, lisible dans l'Outlook local).
  it('ne rend que le mot de passe, pas toute la connexion', () => {
    expect(REGLES_ECRAN_UTILISATEUR).not.toContain("l'utilisateur se connecte lui-meme")
    // « Jamais de saisie » contredisait l'outil : `navigateur_agir` tape, par son NOM, un mot de passe
    // que l'utilisateur a rangé au coffre pour ce site. L'interdit du modèle reste entier.
    expect(REGLES_ECRAN_UTILISATEUR).toMatch(
      /Jamais de saisie de mot de passe par toi : seul `depuisCoffre` de `navigateur_agir` en tape un/u
    )
    const agir = CATALOG.find((c) => c.name === 'navigateur_agir')
    expect(agir?.args).toHaveProperty('depuisCoffre')
    expect(agir?.description).toMatch(/sans que tu voies la valeur/u)
  })

  it('donne la voie d une connexion par mail, et l outil existe', () => {
    expect(REGLES_ECRAN_UTILISATEUR).toMatch(/lien de connexion recu par mail/u)
    expect(gestes()).toMatch(/connexion SANS mot de passe[^.]*lien ou code envoyé par mail/u)
    expect(gestes()).toContain('scripts/outlook-local-lien-connexion.ps1')
    expect(existsSync(join(__dirname, '..', '..', '..', 'scripts', 'outlook-local-lien-connexion.ps1'))).toBe(true)
  })

  // « Consentement » sans borne rendait à l'utilisateur la vérification de SON compte Google,
  // demandée pour SA propre demande, avant même d'ouvrir le lien.
  it('sa demande vaut accord pour connecter ou verifier son compte, et le geste rendu arrive pret', () => {
    expect(REGLES_ECRAN_UTILISATEUR).not.toContain('ou son consentement, en disant')
    expect(REGLES_ECRAN_UTILISATEUR).toContain('consentement a une decision NEUVE')
    expect(REGLES_ECRAN_UTILISATEUR).toContain('sa demande vaut accord')
    expect(REGLES_ECRAN_UTILISATEUR).toMatch(/va jusqu'a l'ecran qui exige ce geste/u)
    expect(gestes()).toContain('QR code prêt à scanner')
  })

  it('laisse le test anti-robot a l utilisateur', () => {
    expect(REGLES_ECRAN_UTILISATEUR).toContain('un test anti-robot (captcha : ne le resous jamais)')
  })
})
