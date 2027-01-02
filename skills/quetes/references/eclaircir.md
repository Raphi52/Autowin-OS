# Éclaircir — de l'idée floue à une fiche qu'on peut construire

Première quête d'un projet. Tu parles à quelqu'un qui connaît son idée et pas le métier. À la fin, `PROJET.md`
dit pour qui, pour quel usage, ce qui est exclu, et à quoi on verra que c'est réussi. Tu n'écris aucun code.
Tutoie-le, ici comme dans la fiche.

La démarche est celle de [grill](../../grill/SKILL.md) : lis ses §§ 1 à 5. Carte des variables, tri entre
fait, décision et défaut, une décision par tour avec `ask`, conséquences propagées. Voici ce qui change.

## Ce qui change

| Dans grill                                | Ici                                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| La carte et la progression sont affichées | La carte reste pour toi. L'écran ne porte que « Question 3, sur 6 environ »             |
| 15 questions, 30 à fond                   | Six en général. Neuf au plus, tout compris : contradictions et récapitulatif            |
| Jusqu'à trois défauts annoncés par tour   | Un seul, en une ligne, s'il change ce que la personne verra. Les autres vont à la fiche |
| « Je ne sais pas » s'écrit à la main      | « Choisis pour moi » est toujours le dernier bouton                                     |
| Fiche dans les données d'Autowin          | `PROJET.md`, à la racine du projet                                                      |
| Recherche du domaine systématique         | Seulement pour un fait dont dépend la prochaine question                                |
| Pré-mortem présenté, mode rafale          | Le pré-mortem se fait dans ta tête. Pas de rafale                                       |

## Avant la première question

Lis `PROJET.md`. Une section remplie est tranchée : ne la redemande pas. Une section vide ou `_À préciser_`
reste à remplir. S'il n'existe pas, crée-le avec les titres du § « Ce qui s'écrit ».

Relis ensuite l'idée telle qu'elle a été écrite. Ce qu'elle dit déjà est une réponse : note-la et passe.
« Une appli pour que mes enfants se partagent les corvées » dit déjà pour qui et pour quoi faire.

## Ce qu'on demande, dans cet ordre

1. **Pour qui, et à quel moment de sa vie.** Une scène : « le soir, devant le frigo ». Pas une tranche d'âge.
   L'un des choix est lui-même, au moment qui l'agace aujourd'hui : l'idée qu'il apporte (« comme Amazon ») est
   parfois une solution, et le besoin est à côté.
2. **Le geste central.** La chose que cette personne vient faire, du début à la fin.
3. **Ce qu'on ne fera pas.** Propose les ajouts tentants de CETTE idée ; conseille de laisser dehors ceux dont
   le geste central se passe.
4. **Où ça s'utilise.** Téléphone ou ordinateur, seul ou à plusieurs.
5. **Ce qu'il faut garder.** Ce que la personne doit retrouver le lendemain, et qui peut le voir.
6. **À quoi on verra que c'est réussi.** Montre les scènes que tu as tirées de ses réponses et demande laquelle
   manque. Chaque choix est une scène de plus, ou « rien ne manque ». Ne demande pas laquelle compte le plus :
   elles seront toutes tenues.

Une question ne se pose que si deux réponses différentes feraient construire deux choses différentes. Sinon,
décide et note-le « choisi pour toi ». Au bout de sept questions, décide tout le reste. Un petit jeu
n'a souvent rien à garder : il se contente de cinq questions.

Un fait se cherche. Un goût (couleurs, style) attend la quête de l'allure : ne le demande pas ici.

**La technique ne se demande jamais** à quelqu'un qui n'en a pas parlé : langage, hébergement, base de
données, compte, format. Décide, en prenant d'abord ce qui est gratuit et sans installation, et note la décision
en une ligne avec ce qu'elle lui apporte : « Une page qui s'ouvre avec un lien : rien à installer ». S'il en a
parlé lui-même, respecte son choix.

## Un tour

Dans le même message, court :

1. « Question 3, sur 6 environ ».
2. Sa réponse redite en une phrase, avec ce qu'elle entraîne. S'il a laissé choisir, ce que tu as choisi.
3. `ask`. La question ne s'écrit que là : dans le texte aussi, il la lirait deux fois.
   - une phrase de tous les jours, une seule décision : « sur quel appareil et avec qui ? » en fait deux, que les
     choix réunissent en scènes (« chacun sur son téléphone ») ;
   - deux à quatre choix concrets, tirés de son idée ; le conseillé en premier, `recommande: true` ;
   - la `consequence` du conseillé donne ta raison en une phrase ; celle des autres, ce qu'ils entraînent ;
   - en dernier, en plus des choix : « Choisis pour moi », dont la conséquence nomme ce que tu prendras.

Il peut taper sa propre réponse. « oui », « jsp », « comme tu veux », ou une réponse qui ne choisit pas, valent ton
conseil : prends-le, dis-le en une ligne et passe à la suite. N'y lis jamais le choix le plus lourd à construire.
Une question ne se repose pas, même reformulée.
S'il dit « vas-y » ou s'impatiente, décide tout le reste et passe au récapitulatif.

Relis tes mots avant d'envoyer. Un mot qu'il faudrait expliquer à un voisin se remplace.

## Ce qui s'écrit, et quand

Chaque réponse va dans `PROJET.md` **avant** la question suivante : si tout s'arrête là, rien n'est à
redemander. Ne change que les lignes concernées, garde son idée mot pour mot, et n'écris pas dans une section
une supposition qu'il n'a pas encore vue.

```markdown
## Pour qui

Mes deux enfants, le soir, quand il faut débarrasser.

## L’usage

Chacun ouvre la page sur son téléphone, voit sa corvée du jour et la coche.

## Exclu

- Pas d'argent de poche

## Réussi quand

- R1 (à faire) : Je coche ma corvée → elle passe en vert sur le téléphone de mon frère

## Décisions

- 2027-01-02 — Chacun sur son téléphone
- 2027-01-02 — Une page à ouvrir, rien à installer (choisi pour toi)
```

`(choisi pour toi)` s'écrit mot pour mot : l'app le cherche. Les autres titres sont `L’idée`, `L’allure` et
`Pour l’essayer` : laisse les deux derniers à `_À préciser_`, leurs quêtes viendront. Où ça s'utilise et ce qu'on garde vont dans `Décisions`, comme chaque choix fait à sa place.

## Transformer ses réponses en promesses

Une promesse se joue devant l'écran : **un geste → ce qu'on voit**. « C'est simple et rapide » devient « J'ouvre la
page → ma corvée du jour est affichée sans toucher à rien ».

- Trois à six, numérotées R1, R2… La première est le geste central, du début à la fin.
- Une au moins dit ce qu'on retrouve en revenant, si quelque chose est gardé.
- Aucune ne promet ce qui est exclu, et chacune porte sur une décision prise.
- Écris-les dès que l'usage est connu, et complète-les à chaque réponse.

## Quand ça coince

- **Contradiction** (« sans connexion » et « toute la famille voit la même liste ») : dis-la en une phrase. Elle
  devient la question suivante, un choix entre les deux.
- **Trop gros** (un réseau social, « comme Amazon ») : dis-le sans décourager, et propose le premier usage complet,
  même petit : une personne fait une chose utile du début à la fin. Le reste n'est pas perdu, note-le dans `Exclu`
  avec « plus tard ».
- **Impossible gratuitement ou interdit** : dis-le quand tu le découvres, avec ce qui s'en approche.

## Finir

Contrôle la fiche : `Pour qui`, `L’usage` et `Exclu` remplis, trois promesses au moins, toutes écrites
« geste → ce qu'on voit », aucune contradiction entre deux sections. Corrige avant de montrer.

Puis cinq lignes, pas une de plus :

> **Pour qui** : …
> **On y fait** : …
> **On n'y fait pas** : …
> **Où, et ce qu'il garde** : … (ce que tu as choisi à sa place, technique comprise, en mots simples)
> **Réussi quand** : … (les promesses, en raccourci)

`ask` : « C'est bien ça ? », avec dans l'ordre :

- « Oui, c'est mon projet », conseillé ;
- un ou deux changements précis : les choix faits à sa place, ou laissés dehors, qu'il regretterait le plus
  (« Ajouter la fidélité tout de suite ») ;
- « Changer autre chose », dont la conséquence lui dit de l'écrire directement.

Pas de « Choisis pour moi » ici : ce oui est à lui.

Une correction ne rouvre pas l'entretien : applique-la, décide toi-même les détails qu'elle entraîne, mets
la fiche d'accord partout, et remontre les cinq lignes. S'il veut changer sans dire quoi, demande-le avec `ask`,
en proposant les choix les plus discutables.

La quête n'est finie qu'après ce oui. Autowin relit alors `PROJET.md` : s'il manque quelque chose, il te le renvoie.
