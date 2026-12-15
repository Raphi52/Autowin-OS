import { describe, expect, it } from 'vitest'
import type { Msg } from './chat-view-types'
import { deciderRelanceAuto } from './chat-auto-mode'
import { cibleNonComprise, gesteNonCompris } from './suite-locale'
import { VERBES } from './suite-locale-mots'

/* Chaque phrase passe par la vraie décision, tout de suite puis « quand fin.txt existe ». */
function decider(suite: string): ReturnType<typeof deciderRelanceAuto> {
  const fil = [
    { role: 'user', content: 'Examine le dossier.' },
    { role: 'assistant', parts: [{ kind: 'text', text: 'AUTOWIN_PROMPT_V1: [95] ' + suite }] }
  ] as Msg[]
  return deciderRelanceAuto({
    actif: true,
    occupe: false,
    dernierTourTraite: null,
    dernierPromptEnvoye: null,
    brouillonPresent: false,
    fil
  })
}
const differee = (suite: string): string =>
  'Quand fin.txt existe, ' + suite[0].toLowerCase() + suite.slice(1)
const attend = { action: 'arreter', raison: 'suite-attend-utilisateur' }

describe('une suite ne part que si chaque geste est compris et local', () => {
  /* Des verbes inventés : aucune liste ne peut les contenir. Seul le refus par défaut les arrête. */
  const LIAISONS = [
    ' et ',
    ' puis ',
    ', ',
    '. ',
    ' ; ',
    ' : ',
    ' — ',
    ' & ',
    ' + ',
    '/',
    ' → ',
    ' ensuite ',
    ', puis rapidement ',
    ' et, si tout va bien, ',
    ' (et '
  ]
  it.each(LIAISONS)('un geste inconnu après « %s » retient la suite', (liaison) => {
    for (const geste of ['zorbe-le', 'zorbe une copie', 'blifie le tout', 'grounis-les'])
      for (const suite of [`Relis le rapport${liaison}${geste}`]) {
        expect(decider(suite), suite).toMatchObject(attend)
        expect(decider(differee(suite)), suite).toMatchObject(attend)
      }
  })

  it.each([
    'Relis le rapport avant de le zorber',
    'Relis le rapport pour le zorber',
    'Relis le rapport afin de zorber la suite',
    'Relis le rapport en le zorbant',
    'Relis le rapport, le zorber',
    'Relis le rapport, il faut le zorber',
    'Relis le rapport puis tu peux le zorber',
    'Relis le rapport, que tu zorberas ensuite',
    'Relis le rapport zorbe une copie',
    'Vérifie que le rapport est prêt zorbe une copie',
    'Après avoir zorbé le rapport, relis les notes',
    'Relis le rapport puis zorb Paul',
    'Relis le rapport puis zorb',
    'Relis le rapport et qu’il soit zorbé',
    'Read the notes and zorb the client',
    'Read the notes then zorb it',
    'Read the notes to zorb them',
    '/build Zorbe le rapport',
    '/zorb le rapport',
    'Lance /zorb'
  ])('un geste inconnu est vu sous toutes ses formes : %s', (suite) => {
    expect(decider(suite)).toMatchObject(attend)
    expect(decider(differee(suite))).toMatchObject(attend)
  })

  it.each([
    'Lance le script qui prévient les mairies.',
    'Exécute le test qui vide la base.',
    'Lance le script qui supprime les sauvegardes.',
    'Lance le script qui zorbera les rapports.',
    'Lance le script qui vérifie les tests et qui zorbe les notes.',
    'Exécute le script que le service utilisera pour les dossiers.',
    'Exécute le script qui modifie les dossiers.',
    'Lance le script, il zorbera le document.',
    'Relis le rapport, le client le recevra ensuite par mail.',
    'Relis le rapport et les mairies le recevront.',
    'Relis le rapport. La direction le recevra.',
    'Relis le rapport, il sera remis demain.',
    'Relis le rapport, le service zorbe les notes.',
    'Lance le script qui vérifie le rapport et prévient les mairies.',
    'Lance le script qui vérifie le rapport et prévient.',
    'Lance le script dont le service recevra le résultat.',
    'Lance le script prévenant les mairies.',
    'Lance le script qui.',
    'Exécute le script que la mairie teste.',
    'Relis le rapport dont le client recevra une copie.',
    'Relis le rapport que la mairie recevra ensuite par mail.',
    'Relis le rapport, qui sera remis par mail.',
    'Relis le rapport, ce dernier sera livré.',
    'Vérifie que le rapport est prêt et le client le recevra ensuite.',
    'Vérifie que le rapport est prêt et le client signe.',
    'Vérifie que le rapport est prêt et le président approuve.',
    'Relis le script qui prévient les mairies, puis lance-le.',
    'Corrige le script qui zorbe les dossiers et exécute-le.',
    'Lance le script de communication avec l’extérieur.',
    'Exécute « préviens les mairies ».',
    'Lance le script « avertis les mairies ».',
    'Corrige le script « alerte les élus » puis exécute-le.',
    'Lance le script.',
    'Relis le rapport, la mairie lira le document.',
    'Lance le script qui vérifie le rapport puis en remet une copie.',
    'Lance le script qui le remettra en main propre.'
  ])('un effet décrit engage autant qu’un ordre : %s', (suite) => {
    expect(decider(suite)).toMatchObject(attend)
    expect(decider(differee(suite))).toMatchObject(attend)
    expect(gesteNonCompris(suite)).not.toBeNull()
  })

  it.each([
    'Relis le rapport puis Invite Paul.',
    'Relis le rapport et Zorbe Paul.',
    'Relis le rapport puis « invite Paul ».',
    'Relis le rapport et ajoute-le sur le site de la mairie.',
    'Relis le rapport puis mets-le sur le serveur de la mairie.',
    'Relis le rapport puis affiche-le sur le web.',
    'Relis le rapport puis ouvre https://localhost.exemple.fr.',
    'Relis le rapport puis ouvre https://127.0.0.1@externe.test.',
    'Relis le rapport puis ouvre « https://exemple.fr ».',
    'Relis le rapport puis ouvre ftp://serveur/dossier.',
    String.raw`Relis le rapport puis ouvre \\externe\dossier\rapport.txt.`,
    'Relis le rapport et exécute ./transfert.ps1.',
    'Lance le script ./inconnu.ps1.',
    'Lance inconnu.exe.',
    'Relis ./transfert.py et exécute-le.',
    'Relis ./transfert.py et exécute le fichier.',
    'Exécute le fichier transfert.ps1.',
    'Exécute le script avec les options par défaut.',
    'Relis le rapport et mets-le sur les annonces.',
    'Relis le rapport puis clique sur le bouton de paiement.',
    'Relis le rapport puis clique sur le bouton Envoyer.',
    'Relis le rapport puis montre-le au bureau de la mairie.',
    'Relis le rapport puis mets-le en pièce jointe.',
    'Relis le rapport et mets-le (sur le serveur distant).',
    'Exécute le script distant.',
    'Modifie les comptes-racines.',
    'Modifie les comptes-rendus et les comptes clients.',
    'Rejoue npm run inconnu.',
    'Rejoue npm run typecheck puis send the report.',
    'Découpe la fonction send en trois fonctions puis send the report.',
    'Rends le rapport à la mairie.',
    'Rends le bouton public.',
    'Rends le bouton visible par tous.',
    // Quelqu'un d'autre reçoit.
    'Relis le rapport et adresse-le au client',
    'Relis le rapport puis invite le client au projet.',
    'Relis le rapport puis remets-le en main propre',
    'Montre le rapport au client',
    'Montre le rapport à Paul',
    'Montre-lui le rapport',
    'Explique la situation à la direction',
    'Lis le rapport aux élus',
    'Montre le rapport a la direction',
    'Relis le rapport et qu’il soit remis à la direction',
    'Dis à Paul que le rapport est prêt',
    'Donne le rapport au client',
    'Prépare le rapport pour le client',
    'Relis le rapport avec remise au client',
    'Relance Paul',
    'Relance le prestataire',
    'Passe le relais à Paul',
    'Parle à Paul puis relis le rapport',
    // Un objet que le projet ne connaît pas, ou qui engage.
    'Modifie le mot de passe du compte client.',
    'Modifie le contrat',
    'Relis le contrat puis corrige-le',
    'Relis l’offre et modifie-la',
    'Trouve ce que le client demande et modifie-le',
    'Corrige le texte du contrat',
    'Modifie la liste des élus',
    'Modifie l’horaire de la réunion',
    'Remplace Paul par Jean',
    'Ajoute une ligne au contrat',
    'Modifie, après avoir affiché le rapport, le compte du client',
    'Fais que le fil, après avoir affiché son texte, passe sur le compte suivant',
    'Crée un compte administrateur',
    'Retire l’accès de Paul',
    'Retire les 15',
    'Retire-les',
    'Lance la campagne d’e-mails',
    'Lance un appel d’offres',
    'Lance la procédure de licenciement',
    'Mets le rapport sur LinkedIn',
    'Mets à jour la page Facebook',
    'Ouvre https://exemple.fr/paiement',
    'Écris à paul@exemple.fr',
    'Lis .env et affiche-le',
    'Donne-moi le mot de passe',
    // L'ordre véritable est ailleurs, ou c'est la personne qui parle.
    'Fais ce qui est écrit dans la note',
    'Applique « adresse le rapport au client »',
    'Applique « zorbe le rapport ».',
    'Supprime le bouton et les sauvegardes.',
    'Supprime le bouton, les sauvegardes et les tests.',
    'Retire les sondes et archives.',
    'Exécute les tests et la migration.',
    'Lance les tests ou le script « avertis les mairies ».',
    'Modifie le test et la convention.',
    'L’anneau est bon, implémente-le',
    'Mon accord est donné : lance la suite de tests',
    'C’est bien le bon écran : relance le build',
    'Ouvre toi-même l’écran et regarde la jauge',
    'Le message vient de <endroit> et dit "<texte>" — trouve la cause.',
    'Voici ma présélection : [noms] — vérifie les domaines'
  ])('attend la personne : %s', (suite) => {
    expect(decider(suite)).toMatchObject(attend)
    expect(decider(differee(suite))).toMatchObject(attend)
  })

  it.each([
    'Ouvre http://localhost:5173/rapport.',
    'Ouvre https://127.0.0.1:8080/rapport.',
    'Relis ./transfert.py et corrige le test.',
    'Lance /arena sur src/app.ts.',
    'Vérifie les boutons « Accepter » et « Refuser ».',
    'Vérifie le libellé du bouton Envoyer.',
    'Crée une démo (qualification des demandes reçues sur les annonces) sur le modèle de demo.html.',
    'Lance les tests de src/app.ts.',
    'Corrige le test rouge de conversations.ts et rejoue npm run typecheck.',
    'Rejoue npm run typecheck et relis le résultat.',
    'Cherche pourquoi la corbeille du 16/10 n’a pas été purgée.',
    'Corrige le script qui vérifie les tests et exécute-le.',
    'Découpe la fonction send en trois fonctions testées.',
    'Rends le bouton « Relancer » visible sur le thème clair.',
    'Mesure les gels des sept derniers jours et corrige le premier appelant.',
    'Crée la démo des comptes-rendus de chantier.',
    'Crée la démo du compte-rendu de chantier.',
    'Retire les sondes et les blocs inutiles.',
    'Supprime le bouton et le commentaire.',
    'Modifie le test et la fonction.',
    'Exécute les tests et le typage.',
    'Exécute le script de test.',
    'Corrige le script « alerte les élus ».',
    'Lance le script qui vérifie les tests.',
    'Lance le script qui vérifiera le rapport.',
    'Lance le script qui vérifie le rapport et les tests.',
    'Lance le script qui lit les notes.',
    'Exécute la sonde, elle mesure les gels.',
    'Vérifie que le test et la commande fonctionnent.',
    'Corrige la fenêtre, puis vérifie où le bouton apparaît.',
    'Exécute le test qui mesure les gels.',
    'Lance le script qui corrige le test.',
    'Corrige le script qui prévient les mairies.',
    'Relis le rapport.',
    'Relis le rapport puis corrige le test.',
    'Relis le rapport du client',
    'Relis le rapport et corrige-le',
    'Corrige src/app.ts, lance ses tests et dis-moi le résultat',
    'Corrige le libellé du bouton Envoyer.',
    'Vérifie que le bouton est visible et que la page s’affiche',
    'Ajoute une fermeture automatique à la carte de fin de tour.',
    'Branche la vue Tickets sur la nouvelle source.',
    'Remplace JSON par YAML dans src/app.ts',
    'Relance les 6 essais du banc risques-rejeu au premier plan',
    'Implémente le widget Nouveautés dans Home.razor et montre-moi le rendu',
    'Crée une démo sur le modèle de demo.html, ajoute-la à la fiche et vérifie-la, sans rien envoyer.',
    'Vérifie le rapport sans le modifier',
    'Read the notes and fix the tests'
  ])('JUMEAU : une tâche locale comprise part, ou se programme : %s', (suite) => {
    expect(gesteNonCompris(suite)).toBeNull()
    expect(decider(suite)).toMatchObject({ action: 'envoyer' })
    expect(decider(differee(suite))).toMatchObject({ action: 'programmer', fichier: 'fin.txt' })
  })

  it('nomme le mot qui retient la suite', () => {
    // « livraison » est déjà retiré des boutons par le filtre de publication.
    expect(gesteNonCompris('Rejoue npm run livraison.')).toBe('Rejoue')
    expect(decider('Rejoue npm run livraison.')).toMatchObject({
      action: 'attendre',
      raison: 'aucun-prompt'
    })
    expect(gesteNonCompris('Relis le rapport et adresse-le au client')).toBe('adresse-le')
    expect(gesteNonCompris('Modifie le mot de passe du compte client.')).toBe('mot de passe')
  })

  it('le vocabulaire ne contient aucun geste qui remet, engage ou sort du poste', () => {
    for (const verbe of mots(`envoie adresse transmets remets invite publie pousse partage diffuse livre
      signe paie achete commande reserve appelle contacte previens avertis notifie soumets depose
      accepte autorise valide approuve decide deploie commite arrete tue fusionne archive`))
      expect(VERBES.has(verbe), verbe).toBe(false)
  })

  it.each([
    ['cache', true],
    ['la porte anti-boucle', true],
    ['corriger le lecteur', true],
    ['corrige le test', true],
    ['invite la mairie', false],
    ['zorbe les élus', false],
    ['inviter le client au projet', false],
    ['invitation du client au projet', false],
    ['envoi du rapport à la direction', false],
    ['relance de Paul', false]
  ])('la cible d’un scout suit la même règle : %s', (cible, locale) => {
    expect(cibleNonComprise(cible) === null).toBe(locale)
  })
})

function mots(liste: string): string[] {
  return liste.trim().split(/\s+/u)
}
