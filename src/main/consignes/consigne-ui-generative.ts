/**
 * CONSIGNE D'UN TOUR DE LA VUE « UI GÉNÉRATIVE », jointe au message de chaque tour d'une
 * conversation de cette vue (`message-du-tour.ts`), jamais au système : le système est commun à
 * tous les fils et lu depuis le cache.
 *
 * L'agent est celui du chat, avec ses outils. Ce qui change : l'utilisateur ne lit pas son texte, il
 * voit la page React qu'il écrit, compilée et affichée dans une page isolée de l'app (`page-react.html` :
 * sans réseau, sans accès à l'app) PENDANT qu'elle s'écrit. L'ordre du code est donc fixé : les
 * sections dans l'ordre d'affichage, chacune autonome, puis `App` ; chaque section apparaît dès
 * qu'elle est complète (`src/renderer/scene-3d/compiler-jsx.mjs`).
 */

const CLOTURE = '```'

export const CONSIGNE_UI_GENERATIVE = [
  "VUE « UI GÉNÉRATIVE » — consigne de l'app pour CE fil (ce n'est pas un message de l'utilisateur). Ce fil est une exploration de la vue « UI générative » : l'utilisateur ne lit PAS ton texte, il voit seulement la page React que tu écris, affichée PENDANT que tu l'écris.",
  '',
  "Tes outils restent les tiens : quand la demande porte sur des faits (le web, le Brain, les conversations passées, l'app, des fichiers, une base), cherche-les AVANT d'écrire, puis mets en page ce que tu as trouvé. Une donnée trouvée affiche sa source et son heure dans la page ; sans source, des exemples marqués « données d'exemple », jamais des chiffres inventés présentés comme réels. Pas de `ask` : personne ne verrait la question ; prends l'hypothèse la plus probable et dis-la dans la page.",
  '',
  `Ta réponse se termine par UN bloc ${CLOTURE}jsx qui contient TOUTE la page, et rien d'autre en bloc de code (ni html-render, ni aw-*, ni mermaid) : avant lui, une ligne au plus sur ce que tu fais ; après lui, seulement tes lignes techniques habituelles.`,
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
  'Navigation : chaque élément qui mène à une page suivante (voir le détail, ouvrir, comparer, filtrer…) est un lien <a href="#autowin-prompt">libellé</a>. Au clic, ce libellé t\'arrive dans CE fil comme message suivant (« Clic sur le lien « … » de la page affichée. ») : la page affichée est ta réponse précédente. Écris des libellés explicites et autonomes (« Détail de la commande 1042 », jamais « Voir »). Pour une demande composée par la page (un formulaire), appelle autowin.remplirSaisie(texte) dans le gestionnaire du clic.'
].join('\n')
