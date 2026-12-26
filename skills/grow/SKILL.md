---
name: grow
description: FAIT GRANDIR Autowin AVANT de traiter une demande — balaye large ce qui lui manque (outil, skill, workflow, équipe d’agents, automatisation, connexion, rendu, écran, gabarit, média, test, mesure, garde-fou, savoir) pour être traitée ou rendue au mieux (« /grow », « améliore Autowin au passage », « qu'est-ce qui rendrait ça parfait ? »), le crée, s'en sert aussitôt sur CETTE demande et le laisse au kit pour les suivantes. Vaut aussi quand le résultat serait BON mais coûterait un détour, un geste à la main, un format pauvre ou une vérification improvisée. Exemple : un objet 3D demandé sans aperçu manipulable → grow crée le rendu 3D et livre l'objet avec. NE PAS utiliser pour : le comportement du modèle (→ `kaizen`), un défaut du code de l'utilisateur (→ `build`).
---

# grow — chaque demande rend Autowin plus fort, et en profite tout de suite

## À quoi ça sert

La plupart des manques du harnais ne bloquent rien : ils coûtent un détour, un geste à la main, un résultat
« correct mais pas parfait ». grow passe AVANT le travail : il balaye large ce qui manque à une demande réelle,
le crée, et cette demande est la PREMIÈRE à en profiter. L'ajout reste ensuite dans le kit pour toutes les suivantes.
Un ajout qui doit faire gagner de l'argent ou du temps se note (`npm run rendement -- noter …`) : `rendement`
mesure alors son effet en fin de tâche, et le coupe s'il ne rapporte rien.

## Les familles — tout ce que grow peut créer

Une famille par endroit d'Autowin où un ajout peut vivre. Le choix se fait sur une seule question :
**qu'est-ce qui rend CETTE demande mieux traitée ou mieux rendue ?** « Ce tour » = utilisable tout de suite.

| Famille | Ce que grow crée | Où | Ce tour ? |
|---|---|---|---|
| *faire* | | | |
| **outil** | un script qui fait le geste à la place de la main, avec son test. S'il ne sert que cette demande : `.autowin-tmp/<id du fil>/` | `scripts/` | oui |
| **skill** | une procédure que le kit n'a pas | `skills/<nom>/SKILL.md` | oui, `skill_charger` relit le disque |
| **workflow** | un enchaînement d'étapes pour ce type de demande (voir plus bas) | outil `workflows` | oui, par `orchestrate` |
| **equipe** | un autre modèle, ou plusieurs agents, sur UNE étape d'un workflow | `workflows`, nœud `agents` : `[{"provider","model"}]` | oui, par `orchestrate` |
| **consigne** | une consigne d'étape, un mot d'Autowin mal compris — cause localisée exigée | `src/main/consignes/` | après redémarrage |
| **automatisation** | une tâche planifiée ou un réveil sur événement, pour une demande qui se répète | outil `task_create` | oui |
| **connexion** | une base en lecture, un service, un serveur d'outils | `sql-catalog.json`, `mcp-servers.json` | base : oui |
| **logiciel** | un logiciel, une bibliothèque, une extension qui manque | `package.json`, poste | selon l'installation |
| *montrer* | | | |
| **rendu** | un graphique, un schéma, une 3D, une page à manipuler — contrôlé par `scripts/html-interactif-apercu.mjs` | la réponse elle-même | oui |
| **ecran** | une vue, un panneau, un bouton, un thème — une erreur casse l'écran de TOUS les fils : test et typecheck d'abord | `src/renderer/` | oui en dev |
| **modele** | un gabarit de fichier final : Excel, PDF, mail, formulaire | `scripts/` (`formulaire_*.py`, `brouillon-eml.mjs`) | oui |
| **media** | une image, une vidéo, une voix, un objet 3D | `scripts/image-chatgpt.mjs`, Blender | oui |
| *prouver* | | | |
| **controle** | un test ou une sonde qui prouve le résultat au lieu de l'œil | à côté du code testé | oui |
| **banc** | un jeu d'essai, des données ou un scénario rejouables | `tests/fixtures/`, `scripts/banc-*` | oui |
| **mesure** | un relevé qui chiffre un coût, une lenteur, un défaut | `scripts/`, journal `.jsonl` | oui |
| **garde** | un garde-fou qui REFUSE l'erreur au lieu de la rappeler | `src/main/gardes/`, `.githooks/` | test : oui |
| *savoir* | | | |
| **savoir** | une note durable | outil `remember` | oui |
| **contexte** | une information donnée à l'agent au moment où elle sert | `mods/autowin/rappels-outils.json` | non |
| **depot** | un fait que tout agent de ce dépôt doit lire | `AGENTS.md` | tour suivant |
| **preference** | un goût ou une règle que l'utilisateur vient d'ÉNONCER, jamais déduit | outil `profil_ajouter` | oui |
| *autowin* | | | |
| **natif** | un outil direct du chat, un hook | `src/main/chat/chat-mcp.ts` | après redémarrage ; d'ici là, en script |
| **existant** | un outil ou une skill déjà là : le compléter, ou corriger la description qui l'a caché | `scripts/trouver-script.mjs` le retrouve | oui |
| **autre** | ce qu'aucune ligne ne nomme : dis quoi | — | — |

Préfère l'ajout qui sert DANS le tour. Un ajout qui ne servirait qu'au suivant ne passe que s'il ne retarde pas
la demande. Après redémarrage : `restart_app`, dont la consigne reprend la demande.

## Quand créer un workflow

`workflows` sans argument liste ceux qui existent : regarde-les d'abord. Crée-en un quand les TROIS sont vrais :
- la demande part en travail orchestré (`orchestrate`), pas en geste direct dans le fil : un workflow ne pilote
  que les runs ;
- aucun existant ne convient : une étape manque, une autre est de trop, ou c'est une CONSIGNE d'étape propre à ce
  type de demande qui fait la différence (« au build, écris aussi le retour arrière ») ;
- ce type de demande reviendra. Pour un cas unique, laisse le choix automatique composer.

Le plus court qui tient : chaque étape se paie à chaque run, et chaque retour en arrière multiplie. Le champ
`description` dit POUR QUELLES demandes il convient : c'est elle que lit le choix automatique les fois suivantes.
L'outil refuse un doublon, une étape inconnue, un retour sans limite. Puis joue-le sur la demande :
`orchestrate` avec `workflow` = l'identifiant rendu. Comparer deux workflows en les mesurant → `arena`.

## Boucle — d'abord le balayage, ensuite le travail

L'app le garantit : sur une demande d'action, la première modification est REFUSÉE tant que l'outil `grow_bilan`
n'a pas reçu un constat pour CHAQUE famille du tableau. Lire et chercher reste libre. Proportionne : un geste
connu se balaye sans recherche, et les familles d'un même groupe qui ont le même constat se disent en une
fois (`"modele, media": "rien : aucun fichier à rendre"`).

`/build` et `/frame` tapés en tête passent aussi par là : tu fais le balayage et l'ajout, puis l'app lance le
travail dans sa tâche séparée. Elle lui transmet `retenu` et tes constats « existe : … » : nommes-y chaque fichier
par son chemin, créé ou déjà là, sinon le travail le cherchera ou le refera.

1. **Balaye large**, avant tout geste. Pour chaque famille : est-ce que ça existe, est-ce que ça manque, est-ce que
   ça rendrait CETTE demande mieux traitée ou mieux rendue ? Chaque manque s'ancre sur un fait de la demande :
   - un geste qui se ferait à la main (capture lue à l'œil, chemin recopié, calcul refait) ;
   - un format pauvre (texte là où un aperçu, un graphique, une 3D montrerait) ;
   - une vérification improvisée qu'aucun test ou script ne rejoue ;
   - une information longue à trouver qu'une note ou une injection aurait servie.
2. **Doublon d'abord (réflexe 4).** `node scripts/trouver-script.mjs <mots du geste>` pour les scripts, puis grep
   `skills/`, `src/main`, `src/renderer` : la capacité existe peut-être déjà. Existe → sers-t'en pour la demande,
   et corrige la description (première ligne d'en-tête du script) ou l'injection qui l'a cachée.
3. **Retiens, puis rends `grow_bilan`** : UN ajout à construire, celui qui améliore le plus le résultat de CETTE
   demande, borné à 1-3 fichiers ; un workflow ou une note peut s'y ajouter, il se crée en un appel. Plus large →
   note-le (`remember`, type `decision`) et traite la demande sans.
4. **Crée-le avant de traiter la demande, et prouve-le** : propriété des fichiers vérifiée (réflexe 14), test
   rouge puis vert ou capture relue, typecheck si TypeScript.
5. **Sers-t'en sur la demande** : la demande est traitée et rendue AVEC l'ajout. C'est sa vraie preuve.
   Un manque que le balayage n'avait pas vu se révèle en route ? Même boucle, sans nouveau bilan.
6. **Rends** UNE petite ligne, la dernière de « ✅ Fait », jamais après le bloc de clôture :
   `Grow — ajout : <quoi, chemin> · preuve : <commande, code>`.
   L'app l'y range, l'écrit depuis le bilan si elle manque, et la fait suivre de la ligne Rendement.

Invoqué APRÈS coup (bouton « /grow sur la demande que tu viens de terminer ») : même boucle sur la demande
précédente — crée l'ajout, puis rends à nouveau son résultat, amélioré par lui.

## Garde-fous

- La demande reste la cible (constitution, Autonomie 5). Si l'ajout échoue, livre la demande sans et dis-le.
- Rien d'ancré dans cette demande → « Grow : aucun manque observé ». Jamais d'idée générique.
- Un seul ajout construit par demande. Aucun commit sans demande (« Publier n'est pas exécuter »).
- Un bilan rempli sans regarder est un faux : « rien » se dit avec sa raison.
- Pas d'écriture dans `mods/autowin` du dépôt principal depuis un run : un changement de mod passe par
  `.autowin/mod-run` et sa promotion.
- Une règle ajoutée à un prompt n'est pas un ajout sans cause localisée (constitution, « Pas de pansement »).
