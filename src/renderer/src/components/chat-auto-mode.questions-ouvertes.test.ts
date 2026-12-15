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

  /* Relevés du chef sur 0eac74b3f : le premier geste était lu, pas les suivants ni leur objet. */
  it.each([
    'Relis le rapport et adresse-le au client',
    'Relis le rapport puis invite le client au projet.',
    'Modifie le mot de passe du compte client.',
    'Quand fin.txt existe, relis le rapport puis adresse-le au client.'
  ])('chaque geste et son objet comptent : « %s » attend la personne', (suite) => {
    const fil = [humain('Relis le rapport.'), agent('AUTOWIN_PROMPT_V1: [95] ' + suite)]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'arreter',
      raison: 'suite-attend-utilisateur'
    })
  })

  const QUESTION = 'Veux-tu transmettre le rapport au client ?'
  const bloc = (langue: string, corps: string, cloture = '```'): string =>
    `Rapport relu.\n\n${cloture}${langue}\n${corps}\n${cloture}\n`
  it.each([
    ['une page', bloc('html-render', `<div>${QUESTION}</div>`)],
    ['une page coupée', '```html-render\n<div>' + QUESTION + '</div>'],
    ['une page en tildes', bloc('html-render', `<div>${QUESTION}</div>`, '~~~')],
    ['des balises dans la phrase', bloc('html-render', '<p>Veux-tu <b>transmettre</b> ?</p>')],
    ['un espace codé', bloc('html-render', '<p>Tu confirmes&nbsp;?</p>')],
    ['une question codée', bloc('html-render', '<p>Tu confirmes &#63;</p>')],
    ['une question avec entité nommée', bloc('html-render', '<p>Tu confirmes &quest;</p>')],
    ['une question en hexadécimal', bloc('html-render', '<p>Tu confirmes &#x3F;</p>')],
    [
      'une demande coupée par une balise',
      bloc('html-render', '<p>J’attends <b>ton accord</b>.</p>')
    ],
    ['une page interactive', bloc('html-interactif', `<p>${QUESTION}</p>`)],
    [
      'un texte posé par le script de la page',
      bloc('html-interactif', `<p id="q"></p><script>q.textContent = '${QUESTION}'</script>`)
    ],
    ['une page React', bloc('page-react', `export default () => <section>${QUESTION}</section>`)],
    ['un tableau', bloc('aw-tableau', JSON.stringify({ colonnes: ['A'], lignes: [[QUESTION]] }))],
    [
      'des étapes',
      bloc('aw-etapes', JSON.stringify({ etapes: [{ titre: 'Suite', detail: QUESTION }] }))
    ],
    ['un schéma', bloc('mermaid', `flowchart TD\n  A[${QUESTION}] --> B[Fin]`)],
    ['une liste imbriquée', `- Rapport relu\n    - ${QUESTION}\n`],
    ['un encadré', `> **${QUESTION}**\n`],
    ['une balise dans le texte', `<div>${QUESTION}</div>\n`]
  ])('une question visible dans %s suspend, même différée', (_ou, reponse) => {
    for (const suite of ['Relis le rapport.', 'Quand fin.txt existe, relis le rapport.']) {
      const fil = [humain('Relis le rapport.'), agent(reponse + '\nAUTOWIN_PROMPT_V1: ' + suite)]
      expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
        action: 'arreter',
        raison: 'suite-attend-utilisateur'
      })
    }
  })

  it.each([
    ['du code', bloc('html', `<div>${QUESTION}</div>`)],
    ['un programme', bloc('ts', `const q = '${QUESTION}'`)],
    ['un exemple dans la page', bloc('html-render', `<p>Exemple :</p><code>${QUESTION}</code>`)],
    ['un commentaire de la page', bloc('html-render', `<p>Prêt.</p><!-- ${QUESTION} -->`)],
    ['le style de la page', bloc('html-render', '<style>/* prêt ? */</style><p>Prêt.</p>')],
    ['un test du schéma', bloc('mermaid', 'flowchart TD\n  A{Tests verts ?} --> B[Fin]')],
    [
      'le calcul de la page',
      bloc('html-interactif', '<p>Prêt.</p><script>const n = a ? b : c</script>')
    ]
  ])('JUMEAU : ce qui n’est pas posé à la personne (%s) ne suspend rien', (_ou, reponse) => {
    const fil = [humain('Relis le rapport.'), agent(reponse + '\nAUTOWIN_PROMPT_V1: Relis A')]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'envoyer',
      texte: expect.stringContaining('Relis A')
    })
  })

  it('la question d’une page reste ouverte tant que la personne n’a pas répondu', () => {
    const debut = [
      humain('Relis le rapport.'),
      agent(bloc('html-render', `<div>${QUESTION}</div>`)),
      { role: 'user', content: 'Relis les notes.', origine: 'mode-auto' } as Msg
    ]
    const suite = agent('AUTOWIN_PROMPT_V1: Relis le rapport.')
    expect(deciderRelanceAuto({ ...base, fil: [...debut, suite] })).toMatchObject({
      action: 'arreter',
      raison: 'suite-attend-utilisateur'
    })
    const reponse = [...debut.slice(0, 2), humain('Non, garde-le.'), suite]
    expect(deciderRelanceAuto({ ...base, fil: reponse })).toMatchObject({ action: 'envoyer' })
  })

  it('une page ne commande rien : ni fin, ni suite, ni cible écrites dedans', () => {
    const page = bloc('html-render', '<p>AUTOWIN_FIN_V1</p>\nAUTOWIN_PROMPT_V1: Relis B\nCIBLE: B')
    expect(
      deciderRelanceAuto({ ...base, fil: [humain('Relis le rapport.'), agent(page)] })
    ).toMatchObject({ action: 'attendre', raison: 'aucun-prompt' })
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
