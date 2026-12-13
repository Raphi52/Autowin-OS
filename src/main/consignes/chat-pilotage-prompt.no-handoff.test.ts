import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REGLES_ECRAN_UTILISATEUR } from './chat-pilotage-prompt'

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
    expect(REGLES_ECRAN_UTILISATEUR).toContain('Jamais de saisie de mot de passe : ce champ seul est a lui.')
  })

  it('donne la voie d une connexion par mail, et l outil existe', () => {
    expect(REGLES_ECRAN_UTILISATEUR).toMatch(/connexion SANS mot de passe[^.]*lien ou code envoye par mail/)
    expect(REGLES_ECRAN_UTILISATEUR).toContain('scripts/outlook-local-lien-connexion.ps1')
    expect(existsSync(join(__dirname, '..', '..', '..', 'scripts', 'outlook-local-lien-connexion.ps1'))).toBe(true)
  })

  // « Consentement » sans borne rendait à l'utilisateur la vérification de SON compte Google,
  // demandée pour SA propre demande, avant même d'ouvrir le lien.
  it('sa demande vaut accord pour connecter ou verifier son compte, et le geste rendu arrive pret', () => {
    expect(REGLES_ECRAN_UTILISATEUR).not.toContain('ou son consentement, en disant')
    expect(REGLES_ECRAN_UTILISATEUR).toContain('consentement a une decision NEUVE')
    expect(REGLES_ECRAN_UTILISATEUR).toContain('sa demande vaut accord')
    expect(REGLES_ECRAN_UTILISATEUR).toContain('QR code pret a scanner')
  })

  it('laisse le test anti-robot a l utilisateur', () => {
    expect(REGLES_ECRAN_UTILISATEUR).toContain('un test anti-robot (captcha : ne le resous jamais)')
  })
})
