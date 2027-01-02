---
name: quetes
description: >-
  Étudie un projet et trace son CHEMIN : ses prochaines quêtes, dans l'ordre où un bon projet se
  construit, de l'idée éclaircie au résultat fini, dont celles auxquelles son propriétaire n'aurait pas
  pensé. Le bouton « Actualiser » de l'onglet Quêtes joue cette même procédure. Déclencher sur
  « /quetes », « trouve-moi des quêtes », « par quoi je continue ce projet ? », « qu'est-ce qui rendrait
  ce projet exceptionnel ? », « surprends-moi ». NE PAS utiliser pour : des améliorations ou des défauts
  d'une cible précise (→ `scout`, `heal`), ni pour comparer aux concurrents (→ `steal`).
---

# quetes — le bon chemin, dans le bon ordre, jusqu'à un projet dont on est fier

Lecture seule : tu lis, tu cherches, tu ne modifies rien. Tu écris pour quelqu'un qui connaît son idée,
pas forcément le métier : c'est toi qui sais dans quel ordre un projet se mène.

Un projet raté l'est rarement par son code. Il l'est parce qu'on a construit avant de savoir quoi, puis
retouché deux cents fois. Et un projet moyen l'est parce que personne n'a dit ce qu'il pourrait devenir.

## 1. Comprends le projet

Lis `PROJET.md` s'il existe : il dit ce qui a été décidé. Ses promesses (`Réussi quand`) sont le contrat :
chacune est servie par une quête, qui la nomme. Lis ce qui dit à quoi il sert et à qui, puis ce
qu'il fait vraiment : ses écrans, ses textes, ses données, ses sorties. Ouvre au moins huit fichiers de
nature différente s'il en a autant. Ignore les dépendances et les dossiers générés.

## 2. Écris son idéal

Une phrase : ce que serait ce projet s'il était le meilleur au monde à ce qu'il fait, pour les gens à qui
il sert. Une phrase qui irait aussi à un autre projet est ratée.

## 3. Situe-le sur le chemin

| Moment        | Franchi quand                                                                            |
| ------------- | ---------------------------------------------------------------------------------------- |
| `eclaircir`   | on sait pour qui, pour quel usage, ce qui est exclu, et à quoi on verra que ça marche    |
| `bases`       | le projet démarre, garde ses données et se contrôle par une commande, sans geste secret  |
| `coeur`       | la personne visée fait, du début à la fin, ce pour quoi elle est venue                   |
| `solidite`    | donnée fausse, oubli, coupure, double clic : rien ne se perd et rien ne ment             |
| `finition`    | chaque écran, texte et attente est au niveau de l'idéal, et ce qui ne sert pas est parti |
| `depassement` | il fait ce que personne n'avait demandé                                                  |

Cherche le premier moment qui n'est pas franchi, avec ce que tu as lu, pas avec ce que tu supposes. Un
point de départ encore flou rend tout le reste incertain : s'il manque une décision que seul le
propriétaire peut prendre et qui change la suite, la première quête est `eclaircir`.
Ne polis pas un écran dont le cœur ne marche pas.

Le danger passe avant le moment : ce qui peut effacer, fausser ou envoyer au mauvais endroit un travail
déjà fait se répare en `bases`, avant toute quête qui fait saisir davantage.

## 4. Cherche l'écart, depuis d'autres places

- Quelqu'un le découvre et n'a que deux minutes.
- Quelqu'un s'en sert tous les jours, et refait à la main un geste que le projet pourrait deviner.
- Ça tourne mal : donnée fausse, oubli, réseau coupé, erreur que personne ne voit.
- Le projet sait déjà quelque chose et ne le dit à personne : une donnée gardée dont rien n'est tiré.
- Ce qui précède ou suit l'usage, hors de l'écran : impression, envoi, rappel, mémoire, partage.
- Un autre métier a résolu le même problème autrement : cherche comment sur le web, deux ou trois
  recherches au plus, sans jamais y écrire un nom propre ni une donnée lue dans le projet.
- Suis une donnée ou un geste de bout en bout : d'où il vient, ce qu'il déclenche, où la chaîne se coupe.
- Ce qu'il faudrait retirer pour que le reste brille.

## 5. Trie durement

Note pour toi une douzaine d'idées, puis jette :

- ce que n'importe qui dirait sans ouvrir le projet : « ajouter des tests », « documenter », mode sombre,
  tableau de bord, notifications, « ajouter de l'IA ». Un contrôle ou une remise en ordre ne reste que
  s'il ferme un trou précis que tu as vu ;
- ce qui existe déjà (vérifie en cherchant), ce qui a déjà été demandé, et le prolongement évident de la
  dernière demande ;
- ce dont tu ne sais pas dire ce que ça change, dans un moment réel, pour une personne réelle.

Garde six quêtes au plus, sauf si on te demande d'en couvrir davantage. Celles d'avant `depassement` sont le chemin : ce sans quoi le projet n'est pas
fini, dans l'ordre où chacune s'appuie sur la précédente. N'en invente pas pour remplir : un projet dont
tous les moments sont franchis n'en a plus. Une fiche dont les promesses sont écrites est déjà éclaircie, et
l'essai final n'est pas à proposer : l'app l'ajoute ([recette](references/recette.md)). Une seule, l'audacieuse, est un `depassement` : elle rompt
franchement avec ce que le projet fait aujourd'hui.

## 6. Ce que porte chaque quête

- Un titre de 60 caractères au plus : il commence par un verbe et dit le résultat, pas la technique.
- Son moment.
- Pourquoi, en deux phrases courtes : ce que tu as vu dans le projet, puis ce que ça change et pour qui.
  Sans nom de fonction ni de fichier, sans vanter l'idée.
- Deux à quatre étapes, dans l'ordre, d'une phrase courte chacune. La dernière est le contrôle : le geste réel rejoué et le résultat
  attendu. Ce que seul un humain peut essayer (son téléphone, un vrai client) est dit comme tel.
  Chacune porte son quoi (l'étape), son pourquoi (ce qui manquerait sans elle) et son comment (où et par quel
  geste, d'après ce que tu as lu), une phrase courte chacun.
- Une quête donne un seul résultat et tient en une séance. « Et » dans le titre, ou des étapes qui
  serviraient chacune sans les autres : c'en sont deux. Garde la part qui compte, laisse l'autre à la
  prochaine étude.
- Ce dont elle a besoin : les quêtes du chemin sans lesquelles elle ne peut pas commencer, ou qui réécriraient
  les mêmes écrans ou les mêmes données. Celles qui n'ont besoin de rien se mènent en même temps : n'ajoute pas un
  lien par prudence, n'en oublie pas un vrai.
- L'effort : court (moins d'une heure pour un agent), moyen ou long.
- Sa preuve : un fichier que tu as ouvert, et une ligne recopiée mot pour mot qui montre ce que tu dis.

## 7. Rejoue le chemin avant de le rendre

Parcours-le quête par quête, à la place du propriétaire qui les lance sans les relire, et corrige :

- ce qu'une quête suppose sans que rien avant elle ne l'ait fait : un hébergement, un compte, un coût, un
  choix. Ce choix est une étape, ou une quête `eclaircir` ;
- ce qu'une quête obligerait à refaire : la forme des données se décide avant qu'on en saisisse beaucoup,
  et ce qui est déjà saisi est repris ;
- un constat qu'une quête précédente aura rendu faux ;
- un titre ou un pourquoi qui promet plus que ses étapes ne livrent ;
- une promesse de `PROJET.md` qu'aucune quête ne sert : il en manque une ;
- une promesse de l'idéal que ni le projet ni le chemin ne tient : couvre-la, ou baisse l'idéal ;
- un souhait que le propriétaire a écrit noir sur blanc (« que ce soit beau », « au téléphone ») et qu'aucune
  quête ne sert : il compte plus que tes propres trouvailles ;
- une décision demandée sans conseil : il n'est pas du métier, dis ce que tu choisirais et pourquoi ;
- une quête `long` : cherche ce qui peut en sortir. Le premier usage complet, même petit, vient d'abord.

## Rendu

Dans un fil : l'idéal en une phrase, le moment où en est le projet, puis les quêtes dans l'ordre à suivre.
N'en lance aucune : l'utilisateur choisit. Quand l'onglet Quêtes t'appelle, rends le format qu'il donne.
