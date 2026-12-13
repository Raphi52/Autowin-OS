---
name: frontend-design
description: Conçoit et réalise une interface à partir d’une maquette choisie ou d’un agencement précis. Sert aussi à chaque variante de /draft. PAS pour choisir entre plusieurs directions visuelles (utiliser /draft).
# Source Anthropic, claude-plugins-official/plugins/frontend-design 1.1.1, skills/frontend-design/SKILL.md
# Adaptation Autowin du 13 décembre 2026 — traduction française condensée, exemples et description adaptés au kit.
license: Apache-2.0 (LICENSE.txt)
---

# Frontend Design

Donne à l’interface une identité que l’on reconnaîtrait même sans son logo. Choisis la palette, les caractères et la composition en fonction de la demande. Ose une solution inhabituelle quand elle aide à comprendre ou à agir.

## Partir du sujet

Identifie le produit, son public et le geste principal. Appuie-toi sur la demande, les contenus réels, la charte et les préférences connues. S’il manque vraiment le sujet, propose une hypothèse concrète à confirmer. Les objets, les matières et le vocabulaire du métier donnent les premières idées. Une interface d’analyse financière et un jeu pour enfants appellent des choix différents. Garde des contenus représentatifs jusque dans les essais.

Place au premier regard ce qui incarne le mieux le sujet. Selon la tâche, ce peut être une carte, une image, une démonstration manipulable, une phrase ou un mouvement. Un grand chiffre accompagné de statistiques se justifie quand ce chiffre guide la décision.

## Préparer puis confronter le dessin à la demande

Avant de coder, établis une courte esquisse pour chaque direction.

- **Couleurs** — donne un rôle à quatre à six teintes de base. Dans un produit existant, reprends ses variables de thème. Pour une identité nouvelle, nomme les teintes et note leurs valeurs.
- **Typographie** — choisis une famille ou deux familles bien distinctes. Fixe leurs usages, le rapport entre les tailles, les graisses, les largeurs et l’espacement.
- **Composition** — résume en une phrase ce que l’œil voit d’abord et où il va ensuite. Croque les zones, l’alignement et leur ordre quand la largeur diminue.
- **Parti pris** — précise quel détail exprime le métier et comment il sert le geste principal.

Confronte l’esquisse au contenu réel. Pourrait-on la réutiliser telle quelle pour un produit sans rapport en remplaçant seulement les mots ? Si oui, reprends l’élément trop générique et indique ce que la nouvelle solution apporte. Respecte les choix déjà arrêtés par l’utilisateur.

Parmi les automatismes à examiner, on retrouve le papier crème avec empattements et accents terre cuite, le noir presque pur avec vert acide, les colonnes serrées façon journal, les cartes toutes identiques et les titres surmontés d’étiquettes en capitales. Ils ont leur place si le sujet le demande. Vérifie aussi l’utilité des ombres, des dégradés, des légendes en chasse fixe et des flèches ajoutées aux boutons.

## Donner un ordre de lecture

Traite la typographie comme un élément de composition. Garde en général moins de 80 caractères par ligne. Des caractères à empattements peuvent accepter des lignes un peu plus longues et davantage d’interligne. Réserve les changements de style dans un titre aux différences de sens.

Chaque filet, contour ou numéro doit indiquer une relation utile. Numérote les éléments quand ils forment une suite, par exemple les étapes d’une procédure. Supprime les titres qui répètent une information visible.

Concentre l’effet le plus marqué sur un élément. Une animation spontanée peut attirer le regard sur une découverte importante. Pour le reste, privilégie les mouvements qui répondent à un geste et expliquent ce qui vient de changer.

## Écrire pour la personne qui utilise l’écran

Choisis des verbes directs, des phrases courtes et les mots du métier. Un bouton indique le résultat du clic. Garde le même nom du début à la fin de l’action, par exemple « Publier » puis « Publié ». Dans un produit existant, respecte les libellés et les icônes de l’écran choisi.

Un écran vide montre le premier geste utile. Une erreur explique ce qui a échoué et comment reprendre. Retire les phrases qui n’aident ni à comprendre ni à décider.

## Réaliser et relire

Contrôle la priorité des sélecteurs CSS, en particulier quand deux règles modifient l’espacement ou la couleur du même élément. Vérifie le résultat rendu aux largeurs réellement utilisées, du téléphone au grand écran. Contrôle le contraste, le parcours et le focus au clavier, ainsi que la réduction des animations.

Relis les captures en regard de la demande. Vérifie ce que l’on distingue d’abord, ce qui reste lisible en petit et le résultat des actions. Retire le détail décoratif le moins utile puis compare. Pour une série de variantes, garde la trace des choix déjà essayés afin de proposer des compositions réellement différentes.
