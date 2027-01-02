# L'allure : montrer avant de coder

Entre les questions et le code, la personne voit ce qu'elle va obtenir. Changer une image coûte une minute,
changer une app coûte des dizaines de retouches. Cette étape finit par une maquette rangée dans le projet, que
toutes les quêtes suivantes suivent. Elle ne code rien de l'app.

Lis `PROJET.md` en entier. S'il ne dit pas encore pour qui, pour quel usage et à quoi on verra que c'est réussi,
arrête-toi : il reste des questions à poser, et une maquette y répondrait à la place de la personne.

## 1. Y a-t-il un écran ?

Il y en a un si quelqu'un regarde ou touche quelque chose que le projet dessine : une app, un site, une fenêtre,
un jeu. Un programme qui range des fichiers, envoie un message ou répond à une commande n'en a pas.

**Sans écran**, montre le résultat et passe, sans question ni maquette :

- compose un exemple complet de ce que la personne recevra : le contenu du fichier, le message tel qu'il
  arrive, le dossier avant et après. Prends les cas écrits dans `PROJET.md`, dont un qui se passe mal ;
- montre-le dans le fil, puis écris-le dans la section L'allure, sous une ligne `Sans écran` :

````markdown
## L’allure

Sans écran

Exemple du résultat :

```text
…
```
````

Dis en une phrase qu'une remarque suffit pour le changer. L'étape est finie : la suite de cette page ne
concerne que les projets avec un écran. N'écris jamais « sans écran » pour un projet qui en a un.

## 2. Trois propositions du même écran

Dessine l'écran du **geste central** : celui où la personne fait ce pour quoi elle est venue. Un seul écran,
trois fois, pas l'accueil, pas les réglages.

- **Au format où il servira.** Téléphone : 390 × 844. Ordinateur : 1280 × 800. `PROJET.md` le dit ; sinon
  déduis-le de l'usage et dis-le en une phrase. Dans le fil, le téléphone se montre en taille réelle ;
  l'ordinateur se dessine fluide, sur toute la largeur disponible.
- **Avec ses vrais contenus** : les noms, les objets, les phrases et les cas de `PROJET.md`. Jamais « Titre 1 »
  ni de faux texte. S'il manque un contenu, invente-le crédible et dis lequel.
- **Franchement différentes.** Chacune a sa réponse à « que voit-on d'abord, et comment agit-on ? ». Cache
  les couleurs : si deux se ressemblent encore, refais-en une. Une des trois surprend.
- **Faisables.** Ne dessine rien que `PROJET.md` exclut, ni une fonction que personne n'a demandée.

Le dessin, les pièges du rendu et le contrôle suivent `skills/draft/SKILL.md`, à lire avant de dessiner. Cette
étape en change quatre choses : **trois** propositions et non six, d'autres boutons, **un seul** tour de
retouches, et pas de nouvelle fournée à chaque réponse.

Dans un dossier temporaire, jamais dans le projet, écris `propositions.json` avec ces champs :

```json
{
  "titre": "À quoi ressemblera <nom du projet>",
  "mixer": false,
  "boutons": ["Je prends la {n} · {nom}"],
  "boutonsFixes": ["Choisis pour moi", "Aucune des trois : montre-m’en trois autres"],
  "css": "…",
  "propositions": [{ "nom": "…", "resume": "…", "visuel": "…", "fonctionnement": "…", "html": "…" }]
}
```

`"mixer": false`, sans `reglages`, `etats` ni `data-calque`, garde l'envoi en un clic. N'emploie pas les boutons
d'origine : « Implémenter » lancerait le code. Les scripts sont dans le dossier d'Autowin, pas dans le projet :
appelle-les par leur chemin entier.

1. `node scripts/draft-planche.mjs <propositions.json> --largeur 430` (téléphone) ou `--largeur 1280` : **lis**
   la capture et compare les trois sans lire leurs titres.
2. `node scripts/draft-carrousel.mjs <propositions.json> --out <tour.md>` : le code 2 nomme les propositions trop
   proches ou mal écrites.
3. `node scripts/html-render-apercu.mjs <tour.md>`, puis avec `--theme holographique-clair --clair` : code 0, captures
   lues.
4. Pose `<tour.md>` dans le fil avec `montrer_bloc`.

Écris au-dessus, en deux phrases : laquelle tu conseilles et pourquoi, pour cette personne. Puis termine ton
tour : le choix lui appartient.

- « Je prends la 2 » : c'est choisi.
- « Choisis pour moi », ou si elle l'a déjà dit pour la suite du projet : prends celle que tu conseilles, et
  continue sans rien redemander.
- « Aucune des trois » : trois autres pistes, pas des variantes. Après deux refus, demande ce qui gêne.
- Un mélange écrit à la main (« la 1 avec la liste de la 3 ») : c'est un choix, fais ce mélange.

## 3. Le geste, du début à la fin

Dessine, dans l'allure choisie, chaque écran que la personne traverse pour faire le geste central : de
l'ouverture au résultat qu'elle voit, les uns après les autres, numérotés, avec une ligne pour chacun qui dit ce
qu'elle vient de faire. Deux à cinq écrans. Un état qui compte dans le geste (rien à faire, ça n'a pas marché)
en est un ; les réglages, l'inscription ou l'aide n'en sont pas. Les données se suivent : ce qui est touché à
l'écran 1 a changé à l'écran 2.

Range-les tout de suite dans le projet :

- `maquettes/allure.html` : tous les écrans sur une page qui s'ouvre seule, couleurs et tailles écrites
  dedans, sans rien chercher sur internet ;
- `maquettes/allure.png` : sa capture entière. Les téléphones côte à côte, les écrans d'ordinateur l'un sous
  l'autre, à leur taille réelle. `node scripts/html-interactif-apercu.mjs maquettes/allure.html --largeurs <largeur de la
page> --out <dossier temporaire>` la produit : copie `page-<largeur>.png`, puis **lis-la**. Il sort en code 7, « fond-opaque » : normal ici,
  cette page n'est pas un bloc du fil. Tout autre défaut se corrige.

Si un de ces fichiers existe déjà, c'est l'ancienne maquette : garde-la sous un nom daté avant de la remplacer.
Les propositions écartées ne vont pas dans le projet.

Montre l'enchaînement dans le fil (`montrer_bloc` avec l'image), et pose **une** question avec des boutons : « On garde cette allure ? » →
« Oui, on construit », « Choisis pour moi », ou elle écrit ce qu'elle veut changer. Applique tout ce qu'elle
demande en une fois, remplace les deux fichiers, montre le résultat, et passe à la suite : c'était le seul
tour. Si elle avait dit « choisis pour moi », ne pose pas cette question : montre et passe.

## 4. Inscris-la

Une fois la réponse reçue, et pas avant, écris dans `PROJET.md` sans toucher aux autres sections :

```markdown
## L’allure

Direction : <l'allure en une ligne : ce qui domine, les couleurs, le ton>
Image : maquettes/allure.png
```

Et une ligne dans Décisions : `- <date> — Allure « <nom> »`, suivie de `(choisi pour toi)` si elle t'a laissé
choisir. La ligne `Image :` ferme l'étape : Autowin vérifie que ce fichier existe. S'il disparaît, l'étape se
rouvre : refais alors la capture depuis `maquettes/allure.html`, sans rien redemander. Si le HTML a disparu aussi, reprends à la deuxième partie.

## Pour les quêtes qui construisent

La maquette est la référence, pas une inspiration.

- Ouvre l'image avant d'écrire un écran ; reprends ses couleurs et ses tailles dans le HTML, ne les estime pas.
- Un écran qu'elle ne montre pas suit le même style. Ne la redessine pas.
- Avant de dire « fini », refais le geste avec les mêmes données et capture chaque écran entier, à la même
  taille. Assemble tes captures dans l'ordre et l'espacement de la maquette, puis pose-les à côté d'elle :
  `node scripts/maquette-cote-a-cote.mjs --paire <la maquette> <ta capture>`. Lis l'image, corrige chaque écart. Celui
  qui ne peut pas l'être se dit à la personne ; il ne se déclare pas « voulu ».
- Si elle demande une autre allure en route, change d'abord la maquette, puis l'app.
