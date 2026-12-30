---
name: rendement
description: >-
  Le pendant de grow : après la tâche, garde ce qui rapporte et coupe ce qui ne rapporte pas. L'app mesure seule
  chaque tâche finie et lance cette skill quand une cause de dépense se répète, ou qu'un changement passé n'a rien
  rapporté. Elle pose alors UN levier réversible (réglage, skill, workflow, consigne, code), dont l'effet est
  mesuré avant/après (§ Boucle). Analyse aussi TOUT ce que l'app stocke des conversations, à la demande :
  « analyse nos conversations », « pourquoi ça coûte si cher », « où on perd du temps / de l'argent »
  (§ Quand la déclencher). PAS pour auditer un livrable → `judge`, corriger un défaut de code → `build`,
  auditer le COMPORTEMENT → `kaizen`.
---

# rendement — du corpus stocké vers le chemin le plus court demande → livrable

## Ce que la skill optimise

Trois grandeurs mesurables, jamais une impression :

- **Qualité finale** — le livrable a-t-il été ACCEPTÉ sans reprise (aucun message utilisateur de correction après) ?
- **Coût** — $ réellement consommés sur la conversation (`activity/*.jsonl`, recoupés par `cost.jsonl`).
- **Durée** — minutes modèle cumulées, et durée mur du premier message au livrable.
  Le gaspillage = ce qui a coûté cher ET a dû être repris. C'est la cible.

## Boucle — grow pousse avant, rendement garde ou coupe après

| Moment                                           | Qui                                                                            | Ce que ça coûte              |
| ------------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------------- |
| Début de tâche                                   | `grow` crée ce qui manque pour CETTE demande                                   | compris dans le tour         |
| Fin de tâche                                     | l'app relève coût, durée et causes (`src/main/chat/rendement-fin-de-tache.ts`) | rien, aucun appel au modèle  |
| Une cause se répète (5 tours et 20 $ en 7 jours) | un passage de cette skill, § Pousser                                           | un tour, un par jour au plus |
| 30 tours comparables après un levier             | l'app rend le verdict : gagne, sans effet, pire                                | rien                         |
| Levier sans effet ou pire                        | un passage de cette skill, § Couper                                            | un tour, même plafond        |

À la fin de « ✅ Fait », l'app écrit elle-même « Rendement — durée · à surveiller », jamais un montant
(`src/main/chat/lignes-de-fin-de-tache.ts`) : ne l'écris pas.
Un passage tourne dans un fil en coulisses, absent de la liste : son issue s'ajoute une fois à cette ligne, à la fin de la
tâche suivante (« en coulisses : levier posé : … »). Elle se lit dans le levier NOTÉ ; du code non envoyé s'y dit « à valider
dans conv-N ».
`npm run rendement` montre les causes et chaque levier avant/après. La skill éteinte dans Réglages › Skills arrête tout.
« Membre » = ce que grow, kaizen ou toi avez ajouté : skill, workflow, réglage, consigne, garde, script.

### Pousser — une cause se répète

1. `npm run rendement`, puis `git log` et `brain_query` sur la cause : un levier déjà en place ou déjà écarté ne se repose pas.
2. Ouvre 2 ou 3 des tours nommés dans le message (`conversation_read`), pas plus. Confirme la cause, ou dis qu'elle est
   fausse et arrête-toi : un tour long peut être une attente normale (lots, tests), un tour cher une tâche difficile.
3. Choisis UN levier, dans cet ordre : couper une étape ou un membre inutile · changer un réglage · améliorer un membre
   existant · en créer un. Le premier est le moins cher à tenir. Défaut de comportement → applique `kaizen` à cette cause.
4. Pose-le et prouve-le (test rouge puis vert, réglage relu), puis note-le :
   `npm run rendement -- noter --cause <id> --geste pousse|coupe --membre "<quoi>" --annuler "<geste exact>"`.
   `--depuis` = le moment où il agit VRAIMENT (après le redémarrage pour du code du moteur).
5. Aucun levier sûr → ne pose rien, dis pourquoi. Un passage sans levier est un résultat.

### Couper — un levier n'a rien rapporté

1. Relis les chiffres : deux semaines de tâches très différentes suffisent à fausser une médiane. Si c'est le cas, dis-le
   et clos le levier « gardé : tâches non comparables ».
2. Sinon défais-le avec son retour arrière noté. Un garde-fou de sécurité, de publication ou de données ne se coupe
   JAMAIS pour le rendement ; une skill s'éteint ou se retire par git, elle ne s'efface pas du disque.
3. `npm run rendement -- clore <id> --motif "retiré : <pourquoi>"`.

## Quand la déclencher — et quand NON

**Déclencheurs** : « analyse nos conversations » · « pourquoi ça coûte si cher » · « comment aller plus vite au bon résultat » · « optimise le chemin demande → livrable » · « où on perd du temps / de l'argent ».
**PAS pour** : auditer un livrable unique → `judge` · corriger un défaut de code → `build` · auditer le COMPORTEMENT depuis un transcript de session → `kaizen`. Ici la matière est le CORPUS stocké et la métrique est ÉCONOMIQUE : coût, durée, nombre de tours jusqu'au livrable ACCEPTÉ.
**La cause se lit dans le fil réel** (`conversation_read`, `conversation_search`, `retrospective`), jamais dans la seule sonde : elle classe, elle n'explique pas. Points d'intégration possibles d'un correctif : règle de routage, consigne de phase, garde-fou de code, skill.

## Procédure

1. **MESURER (déterministe, lecture seule).** `npm run scout:rendement` (options : `--top N`,
   `--json`, `--data <dir>` pour un autre profil). Aucun chiffre de cette skill n'est estimé :
   il vient de la sonde. **Mais la sonde a un corpus FIGÉ** : si la cible n'y figure pas — une
   conversation récente ou EN COURS —, ne pas conclure « hors corpus ». Lire son
   `activity/conv-N.jsonl` (voir « Les LOGS de conversation » plus bas) : il est déjà écrit.
   « Corpus vide » ne se dit qu'après avoir cherché le journal ET ne l'avoir pas trouvé.
   **Sa colonne « reprises » est un plancher** : elle ne reconnaît que quelques mots (« non », « faux »…), soit 2 % des
   tours. Son classement suit donc surtout le coût ; la qualité se lit dans `npm run rendement` (corrections demandées).
   **Ce qui remplit le contexte relu** (socle, terminal, réflexion, Read…) se mesure par
   `node scripts/poids-du-contexte.mjs [--tous] [--seuil-lignes N]` : part de chaque type de contenu
   × étapes qui le relisent, et gain maximal de chaque prise d'économie AVANT de la construire.
2. **CHOISIR la cible.** Les 3-5 conversations en tête du classement gaspillage — et TOUJOURS
   au moins une conversation « bon élève » (coût bas, zéro reprise) comme contrôle négatif :
   sans elle, on attribue à un défaut ce qui n'est que la difficulté de la tâche.
3. **REMONTER À LA CAUSE, par le contenu.** La sonde PROPOSE déjà le tour de bifurcation (section
   « Tour de bifurcation » du rapport : premier tour dont le coût est >= 2x la médiane des tours alors
   qu'il reste >= 50 % du coût à dépenser). C'est un CANDIDAT, pas un verdict : le confirmer par le fil
   réel — `conversation_read`, `retrospective` (outils appelés, refus, verdicts, RUN.md). LE TOUR DE
   BIFURCATION est le premier tour après lequel le coût monte sans que le livrable avance. Nommer la
   cause dans ce vocabulaire, avec la citation exacte comme ancre falsifiable :
   - **cadrage** — demande exécutée telle quelle alors qu'elle arrivait en forme de solution / floue ;
   - **routage** — phase jouée ≠ phase appelée (build sur un besoin non cadré, judge alors qu'il restait du travail) ;
   - **preuve** — « fait » annoncé sans artefact, d'où la reprise au tour suivant ;
   - **redite** — travail déjà fait ailleurs, refait faute d'avoir cherché (`conversation_search`, `brain_query`) ;
   - **surdimensionnement** — fan-out / pipeline complet là où une lecture + une édition suffisaient ;
   - **boucle** — même approche retentée à l'identique après échec.
4. **CHIFFRER LE CHEMIN MINIMAL.** Pour chaque cause : écrire le chemin qui aurait produit le
   MÊME livrable (les tours et outils, dans l'ordre), et le delta mesuré — $ économisés,
   minutes économisées, tours supprimés. Un delta non calculable se marque « non chiffrable »,
   il ne s'invente pas.
5. **RENDRE le plan.** Une table classée par delta décroissant :
   `cause · conv:tour (ancre citée) · chemin réel · chemin minimal · Δ$ · Δmin · point d'intégration`.
   Puis UNE règle par cause dominante, écrite en RÉFLEXE (« au moment où X → fais Y »), jamais en
   interdit (« ne fais plus X ») — un interdit ne laisse aucun comportement à exécuter.
6. **INTÉGRER seulement ce qui est nommé.** Les règles retenues se posent au point qui les
   déclenche vraiment (consigne de phase, règle de routage, garde-fou de preuve, skill). Une règle
   installée sans replay de la situation d'origine n'est pas vérifiée : le dire.

## Les LOGS de conversation — la source de première main

L'app écrit sous `.autowin-data/<profil>/` quatre journaux par conversation. **Les lire est la
première main ; une sonde agrégée est la seconde.** Ils remplacent l'Observatory : ce que
l'Observatory affichait, ces fichiers le PORTENT, et eux se lisent sans ouvrir une vue.

| journal                             | un fichier par | ce qu'il porte                                                                                                                                                                                                         |
| ----------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activity/conv-N.jsonl`             | conversation   | `chat-usage` : `costUsd`, `durationMs`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `provider`, `model`, `reasoningEffort`, `label` (= le message utilisateur du tour) ; `conversation-route` : la phase choisie |
| `causal-trace/conv-N.jsonl`         | conversation   | `message`, `model-response`, `decision`, `injection`, `boundary`, `error`, `response-displayed` — l'enchaînement causal réel                                                                                           |
| `turn-journals/conv-N/`             | tour           | le journal fin du tour : appels, commandes, verdicts                                                                                                                                                                   |
| `prompt-observability/conv-N.jsonl` | conversation   | ce qui est réellement parti au modèle                                                                                                                                                                                  |

**Réflexe.** Au moment où la cible est une conversation NOMMÉE — et TOUJOURS avant d'écrire
« non mesurable », « pas de données » ou « corpus vide » —, ouvrir son `activity/conv-N.jsonl` et
son `causal-trace/conv-N.jsonl` avant de conclure. Une sonde agrégée a un corpus FIGÉ : les
conversations récentes ou en cours n'y sont pas encore, alors que leur journal, lui, est déjà écrit.

**Mesuré.** `scout:rendement` couvrait 25 conversations et ignorait
les trois plus récentes, dont celle analysée. La procédure telle qu'écrite menait à
« hors corpus ». Son journal `activity/<id>.jsonl` portait pourtant les 19 appels, $9,885 et 63,3 min qui
ont permis toute l'analyse. Coût de l'omission : l'analyse entière, ou un chiffre inventé.

**Garde-fous.** Lecture seule, jamais d'écriture sur ces journaux. Un tour à `costUsd = 0` est un
tour NON INSTRUMENTÉ, pas un tour gratuit : l'exclure des moyennes. Et un journal DIT ce qui a été
consommé, jamais si le livrable était bon — l'acceptation se lit dans le fil, pas dans le coût.

## Garde-fous

- **Corrélation ≠ cause.** Une conversation chère peut l'être parce que la tâche était dure. Le contrôle
  négatif de l'étape 2 est OBLIGATOIRE avant d'accuser un défaut de process.
- **Coût de l'analyse.** L'analyse elle-même consomme. Sonde d'abord (gratuite), puis lire au plus
  5 conversations en entier. « Analyse toutes les conversations » = un échantillon NOMMÉ, jamais tout implicitement.
- **Aucune écriture sur le corpus.** La skill ne renomme, ne supprime, ne reclasse aucune conversation.
- **Les tours sans coût** (`$0`) sont des tours non instrumentés, pas des tours gratuits : les exclure
  des moyennes plutôt que de conclure qu'ils étaient efficaces.
- Ne toucher qu'à ce que la demande a nommé (réflexe 9) ; toute règle proposée est déclarée avant d'être posée.
