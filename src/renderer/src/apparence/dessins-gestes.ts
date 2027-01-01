import type { ObjetIcone, Trace } from './dessins-icones'

/**
 * LES ICÔNES DES GESTES ET DES ÉTATS : ce que montrent les boutons, les menus et les lignes de toute l'app
 * (fermer, copier, relancer, chevrons, alertes…). Même règle que `dessins-icones.ts` : chaque objet a son
 * tracé pour les jeux vectoriels et sa case dans la planche des jeux dessinés, 6 colonnes dans cet ordre.
 */
export const OBJETS_DES_GESTES = [
  'fermer',
  'valider',
  'plus',
  'modifier',
  'copier',
  'corbeille',
  'relancer',
  'revenir',
  'chercher',
  'joindre',
  'micro',
  'son',
  'envoyer',
  'arreter',
  'lancer',
  'attendre',
  'enregistrer',
  'alerte',
  'importer',
  'exporter',
  'deplier',
  'fleche',
  'ouvrir',
  'favori',
  'drapeau',
  'etiquette',
  'filtrer',
  'grille',
  'liste',
  'cible'
] as const
export const OBJETS_DES_ETATS = [
  'cadenas',
  'oeil',
  'oeil-ferme',
  'outil',
  'image',
  'document',
  'menu',
  'pointeur',
  'agrandir',
  'reduire',
  'infini',
  'cle',
  'balance',
  'boussole',
  'carte',
  'feu',
  'archive',
  'question',
  'micro-coupe',
  'son-coupe',
  'lieu',
  'etapes',
  'arbre',
  'echange',
  'plein',
  'vide',
  'horloge',
  'interdit',
  'commande',
  'page'
] as const
export type ObjetGeste = (typeof OBJETS_DES_GESTES)[number] | (typeof OBJETS_DES_ETATS)[number]

const disque = (x: number, y: number, r: number): string =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0-${2 * r} 0`

const MICRO: readonly Trace[] = [
  ['p', 'M12 2.4a3.7 3.7 0 0 1 3.7 3.7v5a3.7 3.7 0 0 1-7.4 0v-5A3.7 3.7 0 0 1 12 2.4z'],
  ['g', 'M5.2 11a6.8 6.8 0 0 0 13.6 0M12 17.8v3.4']
]
const HAUT_PARLEUR: Trace = ['p', 'M3.2 9h4L13 4.4v15.2L7.2 15h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z']

/** Le rôle `g` est un trait qui fait l'icône à lui seul : il prend la couleur du bouton qui le porte. */
export const TRACES_DES_GESTES: Readonly<Record<ObjetGeste, readonly Trace[]>> = {
  fermer: [['g', 'M5.5 5.5l13 13M18.5 5.5l-13 13']],
  valider: [['g', 'M4 12.8 9.6 18.4 20 6.4']],
  plus: [['g', 'M12 4.2v15.6M4.2 12h15.6']],
  modifier: [
    ['p', 'M14.2 5.8l4 4L8 20l-5 1 1-5z'],
    ['s', 'M15.6 4.4l1.5-1.5a1.9 1.9 0 0 1 2.7 0l1.3 1.3a1.9 1.9 0 0 1 0 2.7l-1.5 1.5z']
  ],
  copier: [
    [
      's',
      'M5 2.6h8.4a1.8 1.8 0 0 1 1.8 1.8v8.8A1.8 1.8 0 0 1 13.4 15H5a1.8 1.8 0 0 1-1.8-1.8V4.4A1.8 1.8 0 0 1 5 2.6z'
    ],
    [
      'p',
      'M10.6 8.6H19a1.8 1.8 0 0 1 1.8 1.8v9.2a1.8 1.8 0 0 1-1.8 1.8h-8.4a1.8 1.8 0 0 1-1.8-1.8v-9.2a1.8 1.8 0 0 1 1.8-1.8z'
    ]
  ],
  corbeille: [
    ['p', 'M5.2 8h13.6l-1 12a1.6 1.6 0 0 1-1.6 1.5H7.8A1.6 1.6 0 0 1 6.2 20z'],
    ['s', 'M9 2.6h6l.8 2h3.7a1 1 0 0 1 1 1v1.2h-17V5.6a1 1 0 0 1 1-1h3.7z'],
    ['l', 'M10 11.4v6.4M14 11.4v6.4']
  ],
  relancer: [
    ['g', 'M19.4 13.2A7.6 7.6 0 1 1 17.2 6.6'],
    ['g', 'M18.4 2.8v4.8h-4.8']
  ],
  revenir: [['g', 'M4.2 8.4h9.6a5.6 5.6 0 0 1 0 11.2H8.4M8.6 4 4.2 8.4l4.4 4.4']],
  chercher: [
    ['g', 'M15.6 15.6 21 21'],
    ['p', disque(10, 10, 7)],
    ['s', disque(10, 10, 4)]
  ],
  joindre: [
    [
      'g',
      'M20.4 11.2 12 19.6a5.2 5.2 0 0 1-7.4-7.4l8.6-8.6a3.5 3.5 0 0 1 5 5l-8.5 8.5a1.75 1.75 0 0 1-2.5-2.5l7.6-7.6'
    ]
  ],
  micro: MICRO,
  son: [HAUT_PARLEUR, ['g', 'M16.4 9a4.2 4.2 0 0 1 0 6M19 6.2a8.2 8.2 0 0 1 0 11.6']],
  envoyer: [
    ['p', 'M2.6 3.4 22 12 2.6 20.6l2.2-7L14 12 4.8 10.4z'],
    ['s', 'M4.8 10.4 14 12l-9.2 1.6L6 12z']
  ],
  arreter: [['p', 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z']],
  lancer: [['p', 'M7 4.3v15.4a1 1 0 0 0 1.5.9l12.3-7.7a1 1 0 0 0 0-1.8L8.5 3.4A1 1 0 0 0 7 4.3z']],
  attendre: [
    ['p', 'M6.6 4.4h2.6a1 1 0 0 1 1 1v13.2a1 1 0 0 1-1 1H6.6a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1z'],
    ['p', 'M14.8 4.4h2.6a1 1 0 0 1 1 1v13.2a1 1 0 0 1-1 1h-2.6a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1z']
  ],
  enregistrer: [
    ['p', disque(12, 12, 9)],
    ['s', disque(12, 12, 4.6)]
  ],
  alerte: [
    ['p', 'M10.5 3.7a1.7 1.7 0 0 1 3 0l8.2 14.8a1.7 1.7 0 0 1-1.5 2.5H3.8a1.7 1.7 0 0 1-1.5-2.5z'],
    ['l', 'M12 9v5M12 17.4h.01']
  ],
  importer: [
    ['p', 'M3 14.6h4.6l1.4 2.4h6l1.4-2.4H21v4.8a1.6 1.6 0 0 1-1.6 1.6H4.6A1.6 1.6 0 0 1 3 19.4z'],
    ['g', 'M12 2.8v9.4M8 8.4l4 4 4-4']
  ],
  exporter: [
    ['p', 'M3 14.6h4.6l1.4 2.4h6l1.4-2.4H21v4.8a1.6 1.6 0 0 1-1.6 1.6H4.6A1.6 1.6 0 0 1 3 19.4z'],
    ['g', 'M12 12.4V3M8 6.8l4-4 4 4']
  ],
  deplier: [['g', 'M5.4 8.8 12 15.4l6.6-6.6']],
  fleche: [['g', 'M12 4v15.6M5.6 13.2l6.4 6.4 6.4-6.4']],
  ouvrir: [
    ['g', 'M11 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5'],
    ['g', 'M14.4 3.6h6v6M20 4l-8.6 8.6']
  ],
  favori: [['p', 'M12 2.8l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.6l6.5-.9z']],
  drapeau: [
    ['g', 'M5.4 3v18.4'],
    ['p', 'M6 4c4-2.4 7.2 2 13 0l-2.6 4.7L19 13.4c-5.8 2-9-2.4-13 0z']
  ],
  etiquette: [
    [
      'p',
      'M3 4.8A1.8 1.8 0 0 1 4.8 3h6.6a2 2 0 0 1 1.4.6l7.8 7.8a1.9 1.9 0 0 1 0 2.7l-6.5 6.5a1.9 1.9 0 0 1-2.7 0l-7.8-7.8a2 2 0 0 1-.6-1.4z'
    ],
    ['s', disque(7.8, 7.8, 1.7)]
  ],
  filtrer: [
    ['p', 'M4.4 8.2h15.2l-5.2 6v5l-4.8 2.2v-7.2z'],
    ['s', 'M3.4 3.6h17.2a.9.9 0 0 1 .8 1.3l-1 2.3H3.6l-1-2.3a.9.9 0 0 1 .8-1.3z']
  ],
  grille: [
    [
      'p',
      'M4.6 3.2h4.8a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4H4.6a1.4 1.4 0 0 1-1.4-1.4V4.6a1.4 1.4 0 0 1 1.4-1.4z'
    ],
    [
      's',
      'M14.6 3.2h4.8a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4h-4.8a1.4 1.4 0 0 1-1.4-1.4V4.6a1.4 1.4 0 0 1 1.4-1.4z'
    ],
    [
      's',
      'M4.6 13.2h4.8a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4H4.6a1.4 1.4 0 0 1-1.4-1.4v-4.8a1.4 1.4 0 0 1 1.4-1.4z'
    ],
    [
      'p',
      'M14.6 13.2h4.8a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4h-4.8a1.4 1.4 0 0 1-1.4-1.4v-4.8a1.4 1.4 0 0 1 1.4-1.4z'
    ]
  ],
  liste: [['g', 'M4 6h16M4 12h16M4 18h16']],
  cible: [
    ['p', disque(12, 12, 9.4)],
    ['s', disque(12, 12, 5.8)],
    ['p', disque(12, 12, 2.4)]
  ],
  cadenas: [
    ['g', 'M7.4 10.4V7.6a4.6 4.6 0 0 1 9.2 0v2.8'],
    [
      'p',
      'M5.8 10.2h12.4A1.8 1.8 0 0 1 20 12v7.4a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 19.4V12a1.8 1.8 0 0 1 1.8-1.8z'
    ],
    ['s', disque(12, 15.6, 1.8)]
  ],
  oeil: [
    ['p', 'M1.8 12S5.4 5 12 5s10.2 7 10.2 7-3.6 7-10.2 7S1.8 12 1.8 12z'],
    ['s', disque(12, 12, 3.4)]
  ],
  'oeil-ferme': [
    [
      'g',
      'M2.6 8.4c2.7 3.8 6 5.6 9.4 5.6s6.7-1.8 9.4-5.6M5.8 11.8 4 14.2M12 14v3M18.2 11.8l1.8 2.4'
    ]
  ],
  outil: [
    [
      'p',
      'M20.8 6.2l-3.2 3.2-2.9-2.9 3.2-3.2a5 5 0 0 0-6.4 6.4l-7.7 7.7a2.05 2.05 0 0 0 2.9 2.9l7.7-7.7a5 5 0 0 0 6.4-6.4z'
    ]
  ],
  image: [
    [
      'p',
      'M4.2 4h15.6a1.8 1.8 0 0 1 1.8 1.8v12.4a1.8 1.8 0 0 1-1.8 1.8H4.2a1.8 1.8 0 0 1-1.8-1.8V5.8A1.8 1.8 0 0 1 4.2 4z'
    ],
    ['s', 'M4.6 17.8l5-6 3.4 3.8 2.6-2.8 3.8 5z'],
    ['s', disque(16, 8.4, 1.7)]
  ],
  document: [
    [
      'p',
      'M6.2 2.4h7.6l5.6 5.6v11.8a1.8 1.8 0 0 1-1.8 1.8H6.2a1.8 1.8 0 0 1-1.8-1.8V4.2a1.8 1.8 0 0 1 1.8-1.8z'
    ],
    ['s', 'M13.8 2.4l5.6 5.6h-4.4a1.2 1.2 0 0 1-1.2-1.2z'],
    ['l', 'M8 12.4h7.6M8 16.4h5']
  ],
  menu: [
    ['p', disque(12, 5, 2)],
    ['p', disque(12, 12, 2)],
    ['p', disque(12, 19, 2)]
  ],
  pointeur: [['p', 'M4.4 3l15.8 7.4-6.7 2.5-2.7 7.1z']],
  agrandir: [['g', 'M3.8 9V3.8H9M15 3.8h5.2V9M20.2 15v5.2H15M9 20.2H3.8V15']],
  reduire: [['g', 'M9 3.8V9H3.8M15 3.8V9h5.2M20.2 15H15v5.2M3.8 15H9v5.2']],
  infini: [
    [
      'g',
      'M12 12c-2-2.67-3.8-4.2-5.8-4.2a4.2 4.2 0 1 0 0 8.4c2 0 3.8-1.53 5.8-4.2zm0 0c2 2.67 3.8 4.2 5.8 4.2a4.2 4.2 0 0 0 0-8.4c-2 0-3.8 1.53-5.8 4.2z'
    ]
  ],
  cle: [
    ['g', 'M11.2 12.8 20.4 3.6M16.4 7.6l3 3'],
    ['p', disque(7.8, 16.2, 5)],
    ['s', disque(7.8, 16.2, 1.8)]
  ],
  balance: [
    ['g', 'M12 3v17.6M7.4 21h9.2M4 6.4h16'],
    ['p', 'M1.4 14 5 7l3.6 7a3.6 3.6 0 0 1-7.2 0z'],
    ['p', 'M15.4 14 19 7l3.6 7a3.6 3.6 0 0 1-7.2 0z']
  ],
  boussole: [
    ['p', disque(12, 12, 9.4)],
    ['s', 'M16.6 7.4l-3 6.2-6.2 3 3-6.2z']
  ],
  carte: [
    ['p', 'M2.6 5.8 8.8 3v15.4l-6.2 2.8z'],
    ['s', 'M8.8 3l6.4 2.8v15.4l-6.4-2.8z'],
    ['p', 'M15.2 5.8 21.4 3v15.4l-6.2 2.8z']
  ],
  feu: [
    [
      'p',
      'M8.6 1.8h6.8a1.8 1.8 0 0 1 1.8 1.8v16.8a1.8 1.8 0 0 1-1.8 1.8H8.6a1.8 1.8 0 0 1-1.8-1.8V3.6a1.8 1.8 0 0 1 1.8-1.8z'
    ],
    ['s', disque(12, 6.2, 2)],
    ['s', disque(12, 12, 2)],
    ['s', disque(12, 17.8, 2)]
  ],
  archive: [
    ['p', 'M3.8 9.2h16.4v10a1.8 1.8 0 0 1-1.8 1.8H5.6a1.8 1.8 0 0 1-1.8-1.8z'],
    ['s', 'M3.4 3.4h17.2a1 1 0 0 1 1 1v3.8H2.4V4.4a1 1 0 0 1 1-1z'],
    ['l', 'M9.6 13h4.8']
  ],
  question: [['g', 'M7.6 8.4a4.5 4.5 0 1 1 6.9 3.9c-1.7 1.1-2.5 1.9-2.5 3.9M12 20.4h.01']],
  'micro-coupe': [...MICRO, ['g', 'M3.6 3.2l16.8 17.6']],
  'son-coupe': [HAUT_PARLEUR, ['g', 'M16.2 9.2l5.6 5.6M21.8 9.2l-5.6 5.6']],
  lieu: [
    ['p', 'M12 22s7.6-7.2 7.6-12.8a7.6 7.6 0 0 0-15.2 0C4.4 14.8 12 22 12 22z'],
    ['s', disque(12, 9.2, 2.8)]
  ],
  etapes: [['g', 'M2.8 6.2 5 8.4l3.6-4M2.8 16.2 5 18.4l3.6-4M12.4 6.6h8.8M12.4 16.6h8.8']],
  arbre: [
    ['g', 'M12 6v11.6M12 9.6 5 16.4M12 9.6l7 6.8'],
    ['p', disque(12, 4.6, 2.6)],
    ['s', disque(4.6, 18.4, 2.6)],
    ['s', disque(12, 18.4, 2.6)],
    ['s', disque(19.4, 18.4, 2.6)]
  ],
  echange: [['g', 'M4 8h15M14.8 3.8 19 8l-4.2 4.2M20 16H5M9.2 11.8 5 16l4.2 4.2']],
  plein: [['p', disque(12, 12, 6.4)]],
  vide: [['g', disque(12, 12, 6.4)]],
  horloge: [
    ['p', disque(12, 12, 9.4)],
    ['l', 'M12 6.8V12l3.4 2.2']
  ],
  interdit: [
    ['p', disque(12, 12, 9.4)],
    [
      's',
      'M7 10.4h10a.8.8 0 0 1 .8.8v1.6a.8.8 0 0 1-.8.8H7a.8.8 0 0 1-.8-.8v-1.6a.8.8 0 0 1 .8-.8z'
    ]
  ],
  commande: [['g', 'M4.4 5.6 10.8 12l-6.4 6.4M13 18.6h7']],
  page: [
    [
      'p',
      'M4.6 3.6h14.8a1.8 1.8 0 0 1 1.8 1.8v13.2a1.8 1.8 0 0 1-1.8 1.8H4.6a1.8 1.8 0 0 1-1.8-1.8V5.4a1.8 1.8 0 0 1 1.8-1.8z'
    ],
    ['s', 'M4.6 3.6h14.8a1.8 1.8 0 0 1 1.8 1.8v3.4H2.8V5.4a1.8 1.8 0 0 1 1.8-1.8z'],
    ['l', 'M9.4 9.2v11']
  ]
}

/** Une icône et son orientation, en quarts de tour vers la droite. */
export type IconeDuGlyphe = readonly [nom: ObjetIcone, tours?: 1 | 2 | 3]

/** Le symbole écrit dans l'app avec les icônes d'Autowin → l'objet qui le remplace dans les autres jeux. */
export const OBJET_DU_GLYPHE: Readonly<Record<string, IconeDuGlyphe>> = {
  '×': ['fermer'],
  '✕': ['fermer'],
  '✗': ['fermer'],
  '✓': ['valider'],
  '☑': ['valider'],
  '＋': ['plus'],
  '+': ['plus'],
  '✎': ['modifier'],
  '✏': ['modifier'],
  '⧉': ['copier'],
  '🗑': ['corbeille'],
  '↻': ['relancer'],
  '↺': ['revenir'],
  '↩': ['revenir'],
  '↰': ['revenir'],
  '⌕': ['chercher'],
  '🔍': ['chercher'],
  '🔎': ['chercher'],
  '📎': ['joindre'],
  '🔊': ['son'],
  '■': ['arreter'],
  '⏹': ['arreter'],
  '▶': ['lancer'],
  '⏸': ['attendre'],
  Ⅱ: ['attendre'],
  '⏺': ['enregistrer'],
  '⚠': ['alerte'],
  '!': ['alerte'],
  '▾': ['deplier'],
  '▼': ['deplier'],
  '▸': ['deplier', 3],
  '‹': ['deplier', 1],
  '›': ['deplier', 3],
  '↓': ['fleche'],
  '←': ['fleche', 1],
  '↑': ['fleche', 2],
  '⇧': ['fleche', 2],
  '→': ['fleche', 3],
  '⇢': ['fleche', 3],
  '↳': ['fleche', 3],
  '↗': ['ouvrir'],
  '⇪': ['exporter'],
  '★': ['favori'],
  '⚑': ['drapeau'],
  '🏷': ['etiquette'],
  '☰': ['liste'],
  '🎯': ['cible'],
  '👁': ['oeil'],
  '◉': ['oeil'],
  '◌': ['oeil-ferme'],
  '🔧': ['outil'],
  '▧': ['image'],
  '▤': ['document'],
  '📝': ['document'],
  '🔑': ['cle'],
  '⚖': ['balance'],
  '🧭': ['boussole'],
  '🗺': ['carte'],
  '🚦': ['feu'],
  '?': ['question'],
  '⇄': ['echange'],
  '●': ['plein'],
  '○': ['vide'],
  '◎': ['cible'],
  '◷': ['horloge'],
  '⛔': ['interdit'],
  '⏳': ['conversations'],
  '⚙': ['settings'],
  '✦': ['modele'],
  '✨': ['modele'],
  '◇': ['modele'],
  '🗂': ['dossier'],
  '📁': ['dossier'],
  '💻': ['ordinateur'],
  '💬': ['chat'],
  '🤖': ['jarvis'],
  '🧠': ['knowledge'],
  '🧪': ['tests'],
  '⎇': ['branche'],
  '📖': ['contexte']
}
