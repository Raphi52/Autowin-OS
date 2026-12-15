import { describe, expect, it } from 'vitest'
import type { Msg } from './chat-view-types'
import { deciderRelanceAuto } from './chat-auto-mode'

const agent = (t: string): Msg =>
  ({ role: 'assistant', content: t, parts: [{ kind: 'text', text: t }] }) as unknown as Msg
const humain = (t: string): Msg => ({ role: 'user', content: t }) as Msg
const base = {
  actif: true,
  occupe: false,
  dernierTourTraite: null,
  dernierPromptEnvoye: null,
  brouillonPresent: false
}
const SUITE = 'Branche la vue Tickets sur la nouvelle source.'
const avecQuestions = `✅ Fait
1. Source écrite.
📍 Maintenant
- prête
⏳ Reste à faire
- brancher la vue
❓ À éclaircir
1. Les tickets fermés doivent-ils apparaître ?
👉 Recommandé
- brancher la vue Tickets

AUTOWIN_PROMPT_V1: [85] ${SUITE}`

describe('questions « ❓ À éclaircir » restées sans réponse', () => {
  it.each([
    avecQuestions,
    'J’attends ton accord.\nAUTOWIN_PROMPT_V1: Relis A',
    '`Rapport.pdf` est prêt. Tu confirmes ?\nAUTOWIN_PROMPT_V1: Relis A',
    'Tu confirmes ?**\nAUTOWIN_PROMPT_V1: Relis A',
    'Veux-tu transmettre le rapport au client ?\nAUTOWIN_PROMPT_V1: Relis A',
    'AUTOWIN_PROMPT_V1: Transmets le rapport au client.',
    'AUTOWIN_PROMPT_V1: Oui',
    'AUTOWIN_PROMPT_V1: Quand fin.txt existe, publie le rapport.'
  ])('suspend aussi %s', (t) => {
    expect(
      deciderRelanceAuto({ ...base, fil: [humain('Relis le rapport'), agent(t)] })
    ).toMatchObject({ action: 'arreter', raison: 'suite-attend-utilisateur' })
  })

  it.each([
    'Publie le rapport',
    'Réinitialise la base de production',
    'Je confirme la commande',
    'Supprime les archives',
    'Donne accès au dossier',
    'Communique le bilan au client',
    '/git',
    'Valide le paiement',
    'Fais suivre les pièces au prestataire'
  ])('une proposition ne peut autoriser « %s »', (suite) => {
    const fil = [humain('Examine le dossier'), agent('AUTOWIN_PROMPT_V1: ' + suite)]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'arreter',
      raison: 'suite-attend-utilisateur'
    })
  })

  it.each([
    'J’accepte',
    'Tu as carte blanche',
    'Fais-le',
    'À toi de décider',
    'D’accord pour tout',
    'Crée un ticket dans Jira',
    'Relis le rapport puis envoie-le',
    'Écris en base de production',
    'Lance la mise en production',
    'Fais le nécessaire'
  ])('la suite « %s » attend une personne', (suite) => {
    const fil = [humain('Examine le dossier'), agent('AUTOWIN_PROMPT_V1: ' + suite)]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'arreter',
      raison: 'suite-attend-utilisateur'
    })
  })

  it.each([
    'Je t’autorise à procéder.',
    'Tu as mon accord.',
    'Feu vert pour la suite',
    'Applique la recommandation',
    'Choisis toi-même entre JSON et YAML pour le format local.',
    'Propose-moi de nouvelles cibles.',
    'Trouve de nouvelles cibles.',
    'Lance l’envoi du rapport au client',
    'Ouvre un compte chez le prestataire',
    'Relis le bilan puis fais-le',
    'Relis le bilan puis contacte le client',
    'Lance la synchronisation avec le service externe',
    'Lance le paiement',
    'Fais au mieux',
    'Refais la même chose',
    'Relis le bilan et donne les droits à un prestataire',
    'Relis la note puis publie-la en ligne',
    'Lance la suppression des archives',
    'Relis le rapport puis copie-le sur le serveur distant',
    'Contacte le client',
    'Préviens le client après la vérification',
    'Efface toutes les copies',
    'Vide les archives',
    'Purge les données',
    'Ouvre les droits administrateur',
    'Relis le bilan puis préviens le client',
    'Quand fin.txt existe, confirme mon accord',
    'Quand fin.txt existe, mets le rapport en ligne',
    'Quand fin.txt existe, fais-le',
    'Quand fin.txt existe, transfère le rapport au client'
  ])('une suite imprécise ou réservée ne part pas, même plus tard (%s)', (suite) => {
    const fil = [humain('Examine le dossier'), agent('AUTOWIN_PROMPT_V1: ' + suite)]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'arreter',
      raison: 'suite-attend-utilisateur'
    })
  })

  it('JUMEAU : sans rubrique de questions, l’envoi n’en parle pas', () => {
    const sans = avecQuestions.replace(/❓ À éclaircir\n1\.[^\n]*\n/u, '')
    const d = deciderRelanceAuto({ ...base, fil: [humain('ajoute la vue Tickets'), agent(sans)] })
    expect(d).toMatchObject({ action: 'envoyer' })
    if (d.action !== 'envoyer') return
    expect(d.texte).toContain(SUITE)
    expect(d.texte).not.toContain('À éclaircir')
  })
})
