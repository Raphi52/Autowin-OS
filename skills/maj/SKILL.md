---
name: maj
description: >-
  Débloque une MISE À JOUR d'Autowin OS refusée (bouton « Réparer la mise à jour », « la mise à jour
  est bloquée », « l'update ne passe pas ») : compte les conflits sans toucher l'arbre, garde le vrai
  travail local, met de côté le reste sur une branche de secours, fusionne origin/main, vérifie et
  redémarre. NE PAS utiliser pour : trier des travaux non publiés ou des remises de côté hors mise à
  jour (→ `git`), publier ou pousser (jamais sans demande), un autre dépôt qu'Autowin OS.
---

# maj — faire passer la mise à jour sans perdre ni ressusciter de travail

## À quoi ça sert

Le bouton « Réparer la mise à jour » ouvre un fil et y envoie `/maj` suivi de la raison du refus
(`src/renderer/src/components/UpdateBanner.tsx`). Six fils l'ont fait entre conv-712 et conv-1023.
Deux pièges y sont revenus : l'ancienne consigne disait « mets le fichier de côté (git stash) »,
que le garde-fou refuse aux agents (`src/shared/garde-git-destructeur.ts`, la pile de remises de côté
est partagée avec l'utilisateur) ; et une mise de côté sur `autowin/recovery/…` a été publiée puis
poussée toute seule par l'app quelques minutes plus tard (conv-1023 : `src/main/store/worktree-manager.ts`
traite ce préfixe comme un travail d'agent à publier). Le 2026-12-10, le refus ne venait d'aucun
fichier non commité : des commits locaux jamais publiés touchaient un fichier que l'amont avait
découpé en modules. Rien n'était à mettre de côté, il fallait trancher, et à part (étape 4).

## Contrôle d'entrée

- La raison citée vient de `src/main/git/git-update.ts`. Elle peut proposer `git stash` : cette phrase
  s'adresse à un humain. Pour toi, la mise de côté passe par l'étape 3.
- Le dépôt est Autowin OS, branche `main`. Un autre dépôt n'est pas le sujet de cette skill.

## Procédure

### 1. MESURER — sans rien toucher

```
git fetch origin
git status --porcelain
git log --oneline HEAD..origin/main
git merge-tree --write-tree --name-only HEAD origin/main     # conflits, arbre intact
```

Range la raison dans une des formes : fichiers locaux qui seraient écrasés · fichier seulement INDEXÉ
(première colonne de `git status` remplie, et `git diff --name-only HEAD...origin/main -- <f>` vide : une
vraie fusion refuse tout index différent de HEAD, même sur un fichier que l'amont ne touche pas.
`git restore --staged -- <f>` suffit, le contenu ne bouge pas ; ni commit ni mise de côté) ·
dépôt déjà en conflit ·
conflit avec des COMMITS LOCAUX jamais publiés (le fichier en conflit n'est pas dans `git status`, et
`git log --oneline origin/main..HEAD -- <f>` nomme les commits qui le portent : les étapes 2 et 3 ne
le concernent pas, va à l'étape 4, « Fusion à part ») · `fetch` en échec (souvent un `index.lock`
tenu par une lecture git de l'app : attends quelques secondes et retente UNE fois, sinon nomme le
processus) · autre (cite git tel quel).

### 2. ATTRIBUER ET TRIER chaque fichier local en travers du chemin

Pour chaque fichier : `git diff HEAD origin/main -- <f>` et `git log --oneline HEAD..origin/main -- <f>`.

- **Qui l'a écrit ?** Cherche le chemin dans `.autowin-data/autowin-os/conversation-file-trace-spool/events.jsonl`
  (champ `conversationId`). C'est un CANDIDAT, pas une preuve : un fil qui tourne en même temps peut s'y
  voir attribuer les fichiers d'un autre (mesuré conv-1036). Un fil ENCORE EN COURS sur ce fichier :
  ne le touche pas, dis lequel, et attends sa fin plutôt que de lui retirer son travail.
- **Vieille copie reprise ?** Une modification qui REMET ce que main a supprimé ou annulé s'écarte :
  ne réintroduis jamais ce que main a retiré.
- **Vrai travail récent** : il se garde, committé par ses SEULS chemins :

```
git add -- <chemins>                          # un fichier NON SUIVI n'est connu de git qu'après cet ajout
git commit -m "<message> (conv-N)" -- <chemins>
git show --stat HEAD                          # exactement ces chemins : sinon, STOP
```

`git commit -- <chemins>` ne prend QUE les chemins nommés, même quand l'index commun porte déjà le
travail d'un autre fil : ce travail reste dans l'index, hors du commit. Sans le `git add`, un fichier
neuf fait échouer le commit (« pathspec … did not match any file(s) known to git »).
Jamais `git add -A` ni `git add .` : ils ajoutent tout l'arbre.

### 3. METTRE DE CÔTÉ — sur une branche de secours, jamais `git stash`, jamais `autowin/`

Sans toucher HEAD ni l'arbre, avec un index à part :

```
idx="$(git rev-parse --git-dir)/maj-index"
GIT_INDEX_FILE="$idx" git read-tree HEAD
GIT_INDEX_FILE="$idx" git add -- <fichiers>
c=$(git commit-tree "$(GIT_INDEX_FILE="$idx" git write-tree)" -p HEAD -m "sauvegarde(maj): <quoi> (conv-N)")
git update-ref refs/heads/sauvegarde/maj-<AAAA-MM-JJ>-<sujet> "$c"
rm -f "$idx"
git show --stat "$c"                      # chaque fichier y est : sinon, STOP
git checkout HEAD -- <fichiers suivis>    # seulement APRÈS la vérification ci-dessus
rm -- <fichiers non suivis>               # idem : leur seule copie est désormais la branche
```

Un fichier NON SUIVI (`??` dans `git status`) qu'origin/main ajoute bloque aussi la mise à jour
(« untracked working tree files would be overwritten »). `git checkout HEAD --` ne le connaît pas :
il se retire par `rm`, et seulement après avoir vu sa copie dans `git show --stat`.

Le préfixe `sauvegarde/` n'est ni publié ni nettoyé par l'app. Un nom sous `autowin/` le serait.

### 4. FUSIONNER

Aucun conflit compté à l'étape 1 : sur place, `git merge --ff-only origin/main` si aucun commit local
n'est en avance, sinon `git merge origin/main`.

Un conflit se tranche par CONTENU en lisant les deux côtés : deux ajouts indépendants se gardent tous
les deux. Jamais `-X ours` ni `-X theirs` en bloc.

**Fusion à part — un conflit compté à l'étape 1.** Il ne se tranche pas dans le dossier partagé. Un
merge en conflit y reste ouvert pendant que tu tranches : l'interface recharge des fichiers pleins de
marqueurs, et aucun autre fil ne peut committer (« fatal: cannot do a partial commit during a merge »,
code 128). Tranche dans une copie séparée, puis fais avancer `main` d'un seul coup sur la fusion
vérifiée. `<copie>` est un dossier HORS du dépôt, qui n'existe pas encore, le même pour les deux blocs :
`/tmp/autowin-maj-conv-N`. Le terminal oublie les variables entre deux commandes : chaque bloc la redonne.

```
wt="<copie>"
git worktree add --detach "$wt" HEAD
node -e "require('fs').symlinkSync(process.argv[1], process.argv[2], 'junction')" "$PWD/node_modules" "$wt/node_modules"
git -C "$wt" merge origin/main || git -C "$wt" diff --name-only --diff-filter=U   # les fichiers à trancher
```

Le lien vers `node_modules` est celui que l'app pose dans ses propres copies
(`src/main/store/dependances-copie-agent.ts`) : sans lui, ni typage ni test ne tournent dans la copie.

Pour chaque fichier à trancher, lis ton côté (`git -C "$wt" diff origin/main...HEAD -- <f>`) et le leur
(`git -C "$wt" log --oneline HEAD..origin/main -- <f>`). Si l'amont a DÉPLACÉ le code (fichier découpé
en modules), prends sa version (`git -C "$wt" checkout --theirs -- <f>`), retrouve où le code vit
désormais (`git grep -n '<symbole>' origin/main`) et reportes-y ton changement. Puis
`git -C "$wt" add -- <fichiers tranchés>`, et l'étape 5 se fait DANS la copie (`cd "$wt"`), avant de
toucher à `main`. Une dépendance que l'amont ajoute (`git -C "$wt" diff HEAD -- package.json`) n'est pas
dans les modules partagés : ne lance pas d'installation à travers le lien, elle écrirait dans ceux du
dépôt pendant que l'app en vit (`scripts/garde-npm-modules.mjs`). Nomme-la dans le rapport.

Vert seulement :

```
wt="<copie>"
git -C "$wt" commit -m "Mise à jour : fusion de origin/main dans main local (conv-N)"
git merge --ff-only "$(git -C "$wt" rev-parse HEAD)"     # main avance d'un seul coup, sur l'état vérifié
node -e "require('fs').unlinkSync(process.argv[1])" "$wt/node_modules"   # le LIEN d'abord
git worktree remove "$wt"
```

Le lien part AVANT la copie : supprimer la copie à travers lui viderait les modules du dépôt
(`src/main/fichiers/fs-supprimer.ts`). Si l'avance est refusée parce qu'un autre fil a committé
entre-temps, `git -C "$wt" merge main`, revérifie dans la copie, puis rejoue le bloc. Pour abandonner :
`git -C "$wt" merge --abort`, puis les deux dernières lignes du bloc. Le dossier partagé n'a rien vu.

### 5. VÉRIFIER, PUIS REDÉMARRER

`npm run typecheck`, puis `npx vitest run` sur les tests des fichiers tranchés ou committés. Rouge →
corrige ou annule la fusion, ne redémarre pas sur un arbre rouge. Vert → `restart_app`, avec une
consigne de reprise qui vérifie que HEAD est bien le commit fusionné. Rien ne se pousse sans demande.

## Rapport

La raison et sa forme · les conflits comptés à l'étape 1 · **Gardé** (chemins, commit) · **Écarté**
(chemins, et où il reste lisible : branche `sauvegarde/…` et son sha) · pour une fusion à part, ce
qui a été reporté où (fichier de l'amont, fichier où vit désormais le code) · les vérifications avec
leur code de sortie · le commit sur lequel l'app redémarre · les commits locaux toujours en avance
d'origin/main : tant qu'ils ne sont pas publiés, la prochaine mise à jour peut buter de nouveau.

## À ne pas faire

- `git stash`, `git reset --hard`, `git checkout -- .` : refusés, et ils emportent le travail des autres fils.
- Une branche de secours sous `autowin/` : l'app la publie et la pousse toute seule.
- Committer en bloc un fichier qu'un autre fil est en train d'écrire.
- Trancher un conflit dans le dossier partagé : le merge ouvert y bloque les commits de tous les fils.
- Supprimer la copie séparée avant d'en avoir retiré le lien vers les modules : ceux du dépôt partiraient avec.
- Pousser, ouvrir une demande de fusion ou publier : la mise à jour est locale.
