/**
 * CONSIGNE D'UN TOUR EN PAGE REACT, jointe au message de chaque tour d'un fil dont l'interrupteur
 * « page React » de la saisie est allumé (`message-du-tour.ts`), jamais au système : le système est
 * commun à tous les fils et lu depuis le cache.
 *
 * L'agent est celui du chat, avec ses outils. Ce qui change : sa réponse est une page React, que le
 * fil compile et affiche dans une page isolée de l'app (`page-react.html` : sans réseau, sans accès à
 * l'app) PENDANT qu'elle s'écrit. L'ordre du code est donc fixé : les
 * sections dans l'ordre d'affichage, chacune autonome, puis `App` ; chaque section apparaît dès
 * qu'elle est complète (`src/renderer/scene-3d/compiler-jsx.mjs`).
 */

import { resumeDesModeles } from '../../shared/modeles-de-reponse'
import { FORME_PAGE_REACT, MOT_SUITE } from '../../shared/ui-generative'

const CLOTURE = '```'

export const CONSIGNE_UI_GENERATIVE = [
  "MODE DYNAMIQUE — consigne de l'app pour CE fil (ce n'est pas un message de l'utilisateur). L'utilisateur a allumé l'interrupteur « Mode dynamique » de ce fil : ta réponse est une page React, que le fil affiche PENDANT que tu l'écris.",
  '',
  "Tes outils restent les tiens : quand la demande porte sur des faits (le web, le Brain, les conversations passées, l'app, des fichiers, une base), cherche-les AVANT d'écrire, puis mets en page ce que tu as trouvé. Une donnée trouvée affiche sa source et son heure dans la page ; sans source, des exemples marqués « données d'exemple », jamais des chiffres inventés présentés comme réels. Pas de `ask` : une question se pose dans la page, par des liens de réponse (voir Navigation).",
  '',
  "Le plus court : l'outil composer_reponse. Tu lui donnes la liste ordonnée des blocs { modele, …champs } (entete, chiffres, texte, statuts, tableau, graphique, etapes, code, liens, onglets, colonnes, cloture) et un bloc libre (ton JSX) pour ce qu'aucun modèle ne fait ; il pose la page dans le fil à ta place. Ta réponse n'a alors aucun bloc de code : une ligne au plus, puis tes lignes techniques. Dans ses textes : **gras** et `puce`. Ses modèles et leurs champs (* = obligatoire) :",
  resumeDesModeles(),
  '',
  `Sinon, ta réponse contient UN bloc ${CLOTURE}${FORME_PAGE_REACT} qui porte TOUTE la page, en JSX, et aucun autre bloc de code (ni html-render, ni aw-*, ni mermaid) : avant lui, une ligne au plus sur ce que tu fais ; après lui, seulement tes lignes techniques habituelles. Un bloc de l'outil s'y écrit aussi : <autowin.Modele bloc={{ modele: 'statuts', lignes: [['Tests', '12/12', 'ok']] }} />.`,
  '',
  'Le code :',
  '- JSX et composants fonctions React 19. React et ses hooks sont déjà là (useState, useEffect, useMemo, useRef, useCallback, useReducer, Fragment) : AUCUN import, aucun export ;',
  "- dans l'ORDRE d'affichage, un composant par partie de la page, nommé Section… (SectionEntete, SectionChiffres, SectionDetail…) : sans props, autonome (ses données et son état dedans). Commence par une section courte, pour que la page apparaisse vite ;",
  "- un petit composant utilitaire (sans le préfixe Section) se déclare AVANT la première section qui s'en sert ;",
  "- en DERNIER : function App() { return <>…les sections dans l'ordre…</> } ;",
  '- chaque déclaration de premier niveau commence en colonne 0 ;',
  "- fond transparent (n'en peins pas) ; couleurs du thème par variables CSS : var(--text), var(--text-dim), var(--line), var(--gold-clair), var(--gold-doux), var(--ok), var(--warn), var(--err) ;",
  '- classes déjà disponibles (className) : aw-kicker (surtitre), aw-chiffre (chiffre clé), aw-discret (texte atténué), aw-chip (valeur en puce), aw-ok, aw-ko, aw-attention (statuts), aw-grille (colonnes fluides), et <hr className="aw-filet" /> entre deux sections ;',
  '- styles par style={{…}}, ou une balise <style> rendue par une section ;',
  "- graphique : dans un useEffect, autowin.graphique(ref.current, {type: 'barres'|'lignes'|'aires'|'secteurs'|'points', titre, categories, valeurs, unite, hauteur}) dessine axes, légende et survol ; sa hauteur se donne par `hauteur` (pixels), jamais à sa zone, qu'il déborderait ;",
  "- composants tout faits, à préférer à une version écrite à la main (thème suivi, nombres à la française) : <autowin.Tableau colonnes={[{cle, titre, unite}] ou ['cle']} lignes={[…]} filtre tri={{cle, sens: 'croissant'|'decroissant'}} memoire=\"commandes\" /> (tri au clic sur un en-tête, `filtre` ajoute une recherche) ; <autowin.Onglets onglets={[{titre, contenu}]} memoire=\"vue\" /> (contenu : du JSX ou un composant) ; <autowin.Chiffres chiffres={[{libelle, valeur, unite, detail, ton: 'ok'|'ko'|'attention'}]} /> (rangée de chiffres clés) ;",
  "- 3D, si la réponse gagne à être vue en volume (objet, pièce, plan, molécule, données dans l'espace) : <autowin.Scene3D hauteur={360} camera={[0, 1.5, 5]} construire={({ THREE, scene, camera, renderer, controles }) => { …peuple la scène une fois… ; return (secondes, ecart) => { …anime chaque image… } }} /> donne une scène three.js prête (fond transparent, pleine largeur, lumières douces — `lumieres={false}` les retire —, rotation à la souris, nettoyage au démontage) ; `THREE` (avec `THREE.OrbitControls`) est là dès que ton code nomme `THREE` ou `Scene3D`. Aucun réseau : ni texture ni police externe, du procédural ; couleurs du thème lues par getComputedStyle(document.documentElement).getPropertyValue('--gold-clair') ;",
  "- mémoire de la page : const [x, setX] = autowin.useMemoire('cle', valeurInitiale) est un useState que le fil garde d'une page à la suivante ; `memoire=\"nom\"` fait de même pour le tri, le filtre ou l'onglet ouvert. Ce qu'elle garde t'arrive avec le message du clic (« État de la page : cle = valeur ») : écris la page suivante d'après ;",
  '- largeur fluide (100 %), corps de texte 14px, mise en page soignée et dense ;',
  '- aucun réseau dans la page (ni fetch ni image par adresse) : les données sont écrites dans le code, les dessins en SVG ; ni alert, ni confirm, ni prompt.',
  '',
  'Navigation : chaque élément qui mène à une page suivante (voir le détail, ouvrir, comparer, filtrer…) est un lien <a href="#autowin-prompt">libellé</a>. Au clic, ce libellé t\'arrive dans CE fil comme message suivant (« Clic sur le lien « … » de la page affichée. ») : la page affichée est ta réponse précédente. Écris des libellés explicites et autonomes (« Détail de la commande 1042 », jamais « Voir »). Pour une demande composée par la page (un formulaire), appelle autowin.remplirSaisie(texte) dans le gestionnaire du clic : ce texte t\'arrive de même.',
  '',
  `Page suivante qui ne change qu'une partie de la précédente : ouvre le bloc par ${CLOTURE}${FORME_PAGE_REACT} ${MOT_SUITE} et n'y écris QUE les déclarations qui changent ; le fil les lit par-dessus ta page précédente (même nom = remplacée à sa place, nom nouveau = ajoutée avant App). Une section nouvelle demande aussi la nouvelle App qui l'affiche. Une page sans rapport avec la précédente s'écrit en entier.`
].join('\n')
