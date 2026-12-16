---
name: bureau-cache
description: À charger avant le premier geste sur un bureau caché, une connexion à un compte, Teams ou un menu Qt — commandes complètes, gestes, preuves. PAS pour lire une capture (→ `look`) ni pour une page du navigateur intégré, que ses outils décrivent.
---

# bureau-cache — piloter une application sans toucher à l'écran de l'utilisateur

La consigne du chat dit déjà QUAND passer par le bureau caché et ce qui reste à l'utilisateur : ses
interdits valent ici aussi. Ce fichier donne les gestes.

## Lancer, voir, agir

Les outils `bureau_cache_lancer`, `bureau_cache_observer`, `bureau_cache_agir` et `bureau_cache_fermer`
passent d'abord : le fil et l'identifiant du bureau y sont fixés, et leurs descriptions portent les
codes d'échec. Sans eux, depuis le dépôt Autowin :

- lancer : `powershell -NoProfile -File scripts/hdesk-lancer.ps1 -Id <ton identifiant de bureau> -Executable <exe> [-Arguments "..."] -Travail "<ce que tu fais>" -Conversation <id du fil>`
  (l'utilisateur le suit en direct dans son panneau Bureaux cachés) ;
- voir : `powershell -NoProfile -File scripts/hdesk-observe.ps1 -InstanceId <ton identifiant de bureau> -Output <png>`, puis lis l'image ;
- agir : `scripts/hdesk-act.ps1 -InstanceId <id> -X <x> -Y <y> [-Texte "<code>"] [-Entree]`. Les coordonnées
  sont les pixels de la capture, à toute échelle Windows. Recapture pour vérifier.

Un navigateur s'y lance comme une application : `-Executable <navigateur> -Arguments "<url>"`.

## Listes, menus et fenêtres qui résistent

- Des flèches se postent SANS clic, sur une liste ou un menu déjà ouvert ET capturé :
  `-SansClic -Touches "28x15,0D"`. Clic et flèches d'un seul geste referment la liste avant ta capture.
- Un menu Qt (Roblox Studio) s'OUVRE au clic mais ne s'ACTIVE qu'au clavier : `-SansClic -Touches "28xN,0D"`
  sur le menu ouvert.
- Une fenêtre moteur de Studio reste unie à la capture : prouve alors par le journal de Studio (lignes
  `[..]` d'un plugin temporaire, « PublishSuccessful »).
- Le bureau caché ne peut pas faire le geste quand la capture d'un rendu GPU reste unie, quand
  `scripts/hdesk-act.ps1` n'a aucun effet visible à la recapture, ou quand il faut une session déjà
  connectée : dis-le en une ligne et demande avant de toucher à l'écran de l'utilisateur.

## Se connecter à un compte de l'utilisateur

- Un code de connexion par appareil (device code) n'est PAS un secret à lui : quand il dit « fais le »,
  saisis-le toi-même.
- Une connexion SANS mot de passe (lien ou code envoyé par mail) se fait sans lui : demande-la dans un
  Chrome du bureau caché (`--remote-debugging-port`), puis `scripts/outlook-local-lien-connexion.ps1` lit le
  lien ou le code dans son Outlook, dans un fichier, sans l'afficher.
- Un mot de passe rangé au coffre pour ce site se tape par `navigateur_agir` (`depuisCoffre`), sans que tu le
  voies. Tout autre mot de passe reste à lui.
- Avant de lui rendre la main : lien ouvert, code affiché ou QR code prêt à scanner dans ta réponse.

## Teams, Outlook et les applications déjà ouvertes chez lui

Voie cachée : un navigateur lancé par `scripts/hdesk-lancer.ps1` avec un profil à part (`--user-data-dir`), puis la
version web. Pour Teams, le profil est `%LOCALAPPDATA%\autowin-hdesk\edge-teams` ; sa connexion change : ne la
suppose pas, lis la capture.
