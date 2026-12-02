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

import { FORME_PAGE_REACT } from '../../shared/ui-generative'

const CLOTURE = '```'

export const CONSIGNE_UI_GENERATIVE = [
  "RÉPONSE EN PAGE REACT — consigne de l'app pour CE fil (ce n'est pas un message de l'utilisateur). L'utilisateur a allumé l'interrupteur « page React » de ce fil : ta réponse est une page React, que le fil affiche PENDANT que tu l'écris.",
  '',
  "Tes outils restent les tiens : quand la demande porte sur des faits (le web, le Brain, les conversations passées, l'app, des fichiers, une base), cherche-les AVANT d'écrire, puis mets en page ce que tu as trouvé. Une donnée trouvée affiche sa source et son heure dans la page ; sans source, des exemples marqués « données d'exemple », jamais des chiffres inventés présentés comme réels. Pas de `ask` : une question se pose dans la page, par des liens de réponse (voir Navigation).",
  '',
  `Ta réponse contient UN bloc ${CLOTURE}${FORME_PAGE_REACT} qui porte TOUTE la page, en JSX, et aucun autre bloc de code (ni html-render, ni aw-*, ni mermaid) : avant lui, une ligne au plus sur ce que tu fais ; après lui, seulement tes lignes techniques habituelles.`,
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
  "- graphique : dans un useEffect, autowin.graphique(ref.current, {type: 'barres'|'lignes'|'aires'|'secteurs'|'points', titre, categories, valeurs, unite}) dessine axes, légende et survol ;",
  '- largeur fluide (100 %), corps de texte 14px, mise en page soignée et dense ;',
  '- aucun réseau dans la page (ni fetch ni image par adresse) : les données sont écrites dans le code, les dessins en SVG ; ni alert, ni confirm, ni prompt.',
  '',
  'Navigation : chaque élément qui mène à une page suivante (voir le détail, ouvrir, comparer, filtrer…) est un lien <a href="#autowin-prompt">libellé</a>. Au clic, ce libellé t\'arrive dans CE fil comme message suivant (« Clic sur le lien « … » de la page affichée. ») : la page affichée est ta réponse précédente. Écris des libellés explicites et autonomes (« Détail de la commande 1042 », jamais « Voir »). Pour une demande composée par la page (un formulaire), appelle autowin.remplirSaisie(texte) dans le gestionnaire du clic : ce texte t\'arrive de même.'
].join('\n')
