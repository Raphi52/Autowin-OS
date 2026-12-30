# Alexa → Autowin (skill « mon pilote »)

Alexa → adresse publique Tailscale Funnel → `relais.mjs` (127.0.0.1:8791) → point d'entrée local d'Autowin.

- **Skill** : privée, fr-FR, mode Development. Ses phrases sont dans `modele-alexa.json`, à coller dans le
  JSON Editor de la console Alexa, puis « Build skill ».
- **Réglage, demandes, journal** : `.autowin-data/autowin-os/alexa/` (`config.json` = `{ "skillId": "…" }`).
- **Lancer** : `node integrations/alexa/relais.mjs`, puis `tailscale funnel --bg 8791`.
  Depuis une copie de travail, donner `AUTOWIN_DATA_DIR`.
- **Démarrage avec Windows** : raccourci « Relais Alexa Autowin » du dossier Démarrage (`shell:startup`) vers
  `demarrer.vbs` ; le supprimer arrête le lancement automatique. Tailscale rouvre seul l'adresse publique.
- **Fermer l'accès public** : `tailscale funnel --https=443 off`.
- **Tests** : `npx vitest run integrations/alexa/relais.test.mjs`.

À savoir avant de modifier :

- Skill ouverte, Alexa range toute phrase dans `DemandeIntent` : les commandes se trient dans `dialogue.mjs`.
- Le relais n'ajoute jamais le mot « écran » : Autowin n'agit sur l'écran réel que si l'utilisateur l'a dit.
- Ni code vocal ni confirmation (choix de l'utilisateur) ; la signature d'Amazon et l'identifiant de la skill
  sont vérifiés, car l'adresse est publique.
- Alexa abandonne après 8 s : l'envoi rend la main aussitôt, la réponse se demande ensuite.
