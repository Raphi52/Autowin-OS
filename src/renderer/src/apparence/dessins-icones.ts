import type { JeuIcones } from './apparence'

/**
 * LES JEUX D'ICÔNES du menu de gauche et des tuiles de l'Accueil.
 *
 * Trois sortes, sous le même nom d'objet :
 *  - `autowin` : ce que l'app affichait déjà (l'émoji du menu, rien sur une tuile) ;
 *  - une planche dessinée (`assets/apparence/icones/<jeu>.webp`) : 5 colonnes, 4 rangées, dans l'ordre
 *    de `OBJETS`. En ajouter une : le fichier, une ligne dans `JEUX_ICONES` et sa règle dans
 *    apparence.css ;
 *  - un jeu vectoriel : les tracés ci-dessous, peints par apparence.css selon leur rôle, donc aux
 *    couleurs du thème.
 */
export const OBJETS = [
  'accueil',
  'chat',
  'workflows',
  'knowledge',
  'observatory',
  'task-manager',
  'worktree',
  'besoins',
  'tests',
  'agents-distants',
  'settings',
  'mails',
  'enregistrements',
  'agenda',
  'routines',
  'notifications',
  'conversations',
  'jarvis',
  'apparence'
] as const
export type ObjetIcone = (typeof OBJETS)[number]

export const JEUX_DESSINES: readonly JeuIcones[] = ['vives', 'vitrail']

/** Le rôle d'un tracé : `p` le corps, `s` la deuxième matière, `d` le détail, `l` un simple trait. */
type Trace = readonly ['p' | 's' | 'd' | 'l', string]

const disque = (x: number, y: number, r: number): string =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0-${2 * r} 0`

export const TRACES: Readonly<Record<ObjetIcone, readonly Trace[]>> = {
  accueil: [
    ['p', 'M5 10v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V10l-7-6z'],
    ['s', 'M12 2.6 2.2 11.2l1.7 1.9L12 6l8.1 7.1 1.7-1.9z'],
    ['d', 'M9.8 21v-5.4a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1V21z']
  ],
  chat: [
    ['s', 'M12 10h8a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2v3l-3.6-3H12a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z'],
    [
      'p',
      'M4 3.5h11a2 2 0 0 1 2 2v6.2a2 2 0 0 1-2 2H9.2L5 17.2v-3.5H4a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2z'
    ],
    ['l', 'M6 8.6h.01M9.5 8.6h.01M13 8.6h.01']
  ],
  workflows: [
    ['p', 'M13.6 2 4.4 13.4h6L9.4 22l10.2-12.2h-6.4z'],
    ['s', 'M13.6 2 4.4 13.4h6z']
  ],
  knowledge: [
    [
      'p',
      'M11.4 4.4A3 3 0 0 0 6 5.4 3.3 3.3 0 0 0 3.6 9.2a3.4 3.4 0 0 0-.1 5A3.3 3.3 0 0 0 6 18.6a3 3 0 0 0 5.4 1z'
    ],
    [
      's',
      'M12.6 4.4a3 3 0 0 1 5.4 1 3.3 3.3 0 0 1 2.4 3.8 3.4 3.4 0 0 1 .1 5 3.3 3.3 0 0 1-2.5 4.4 3 3 0 0 1-5.4 1z'
    ],
    ['l', 'M11.4 9.4H9M6 12.4h2.6M11.4 15.4H9.2M12.6 9.4H15M18 12.4h-2.6M12.6 15.4h2.2']
  ],
  observatory: [
    ['l', 'M11 13.5 7.6 21.4M11 13.5l3.6 7.9M11 13.5v7.9'],
    ['p', 'M3 11.4 15 5l2.6 4.9-12 6.4z'],
    ['s', 'M15.6 3.6l2.8-1.5 3.6 6.7-2.8 1.5z'],
    ['d', disque(11, 13.4, 1.7)]
  ],
  'task-manager': [
    ['p', 'M4.5 4.5h13a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-12a2 2 0 0 1 2-2z'],
    ['s', 'M2.5 9.4V6.5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v2.9z'],
    ['l', 'M7 2.6v3.6M15 2.6v3.6'],
    ['d', disque(17.4, 17, 4.6)],
    ['l', 'M17.4 14.7V17l1.7 1']
  ],
  worktree: [
    ['s', 'M10.4 13h3.2l.9 8.6h-5z'],
    ['p', 'M12 2.4a5 5 0 0 1 4.9 4 4.6 4.6 0 0 1-.6 9.2H7.7a4.6 4.6 0 0 1-.6-9.2 5 5 0 0 1 4.9-4z'],
    ['d', 'M12 11.6c0-2.6 1.6-4 4.2-4.2-.1 2.7-1.6 4.2-4.2 4.2z'],
    ['l', 'M12 18v-7']
  ],
  besoins: [
    [
      'p',
      'M4.3 3h15.4A1.8 1.8 0 0 1 21.5 4.8v14.4a1.8 1.8 0 0 1-1.8 1.8H4.3a1.8 1.8 0 0 1-1.8-1.8V4.8A1.8 1.8 0 0 1 4.3 3z'
    ],
    ['s', 'M5.4 6.2h5.8v5.8H5.4z'],
    ['d', 'M12.9 6.2h5.8v5.8h-5.8z'],
    ['s', 'M12.9 13.7h5.8v4.2h-5.8z'],
    ['l', 'M5.8 14.6h5M5.8 17.2h3.4']
  ],
  tests: [
    ['l', 'M3.6 3.6l7 7'],
    [
      's',
      'M14.2 15.6l1.4-1.4 5 5a1.6 1.6 0 0 1 0 2.2 1.6 1.6 0 0 1-2.2 0l-4.2-4.2a1.1 1.1 0 0 1 0-1.6z'
    ],
    [
      'p',
      'M20.8 6.2l-3.2 3.2-2.9-2.9 3.2-3.2a5 5 0 0 0-6.4 6.4l-7.7 7.7a2.05 2.05 0 0 0 2.9 2.9l7.7-7.7a5 5 0 0 0 6.4-6.4z'
    ]
  ],
  'agents-distants': [
    ['s', 'M8 17.6 5.2 21.6h8.4l-2.4-3z'],
    ['p', 'M3.4 6.8 17.2 20.6A9.8 9.8 0 0 1 3.4 6.8z'],
    ['l', 'M10.4 13.6l4.2-4.2M16.4 3a5.6 5.6 0 0 1 4.6 4.6'],
    ['d', disque(15.4, 8.6, 1.9)]
  ],
  settings: [
    [
      'p',
      'M9.7 2.7h4.6l.2 2.7.4.1L17 3.8 20.2 7l-1.7 2.1.1.4 2.7.2v4.6l-2.7.2-.1.4 1.7 2.1-3.2 3.2-2.1-1.7-.4.1-.2 2.7H9.7l-.2-2.7-.4-.1L7 20.2 3.8 17l1.7-2.1-.1-.4-2.7-.2V9.7l2.7-.2.1-.4L3.8 7 7 3.8l2.1 1.7.4-.1z'
    ],
    ['s', disque(12, 12, 3.6)]
  ],
  mails: [
    [
      'p',
      'M4 5h16a1.7 1.7 0 0 1 1.7 1.7v10.6A1.7 1.7 0 0 1 20 19H4a1.7 1.7 0 0 1-1.7-1.7V6.7A1.7 1.7 0 0 1 4 5z'
    ],
    ['s', 'M2.6 5.8 12 13.6l9.4-7.8A1.7 1.7 0 0 0 20 5H4a1.7 1.7 0 0 0-1.4.8z'],
    ['d', disque(12, 13, 2.1)]
  ],
  enregistrements: [
    ['s', 'M8 19.8h8a.9.9 0 0 1 0 1.8H8a.9.9 0 0 1 0-1.8z'],
    ['p', 'M12 2.4a3.7 3.7 0 0 1 3.7 3.7v5a3.7 3.7 0 0 1-7.4 0v-5A3.7 3.7 0 0 1 12 2.4z'],
    ['d', 'M8.3 7.6h7.4v2H8.3z'],
    ['l', 'M5.4 11a6.6 6.6 0 0 0 13.2 0M12 17.6v2.2']
  ],
  agenda: [
    ['p', 'M12 6.4C10 4.8 6.4 4.2 2.6 4.8v13.6c3.8-.6 7.4 0 9.4 1.6z'],
    ['s', 'M12 6.4c2-1.6 5.6-2.2 9.4-1.6v13.6c-3.8-.6-7.4 0-9.4 1.6z'],
    ['d', 'M15.4 4.9v6.9l1.6-1.4 1.6 1.4V4.6z'],
    ['l', 'M5.2 9c1.7-.1 3.1.1 4.3.6M5.2 12.4c1.7-.1 3.1.1 4.3.6']
  ],
  routines: [
    ['l', 'M7 18.4 4.8 21M17 18.4l2.2 2.6'],
    ['s', 'M2.7 8A3.6 3.6 0 0 1 8.3 3.6zM21.3 8a3.6 3.6 0 0 0-5.6-4.4z'],
    ['p', disque(12, 13, 7.5)],
    ['d', disque(12, 13, 1.3)],
    ['l', 'M12 8.8V13l2.9 1.7']
  ],
  notifications: [
    ['d', 'M9.4 18.4a2.6 2.6 0 0 0 5.2 0z'],
    ['p', 'M12 3a6 6 0 0 1 6 6c0 4.4 1.3 5.7 2.6 7.6H3.4C4.7 14.7 6 13.4 6 9a6 6 0 0 1 6-6z'],
    ['s', 'M4 16h16a1.3 1.3 0 0 1 0 2.6H4A1.3 1.3 0 0 1 4 16z'],
    ['l', 'M12 3V1.8']
  ],
  conversations: [
    ['p', 'M6.8 4h10.4c0 4-3.8 5.6-3.8 8s3.8 4 3.8 8H6.8c0-4 3.8-5.6 3.8-8S6.8 8 6.8 4z'],
    ['d', 'M8.8 19.4c.4-2.2 2-2.8 3.2-3.8 1.2 1 2.8 1.6 3.2 3.8z'],
    ['s', 'M5.4 2h13.2v2.6H5.4zM5.4 19.4h13.2V22H5.4z']
  ],
  jarvis: [
    ['l', 'M12 7.4V4.6M2 12v3M22 12v3'],
    ['p', 'M7 7h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3z'],
    [
      's',
      'M8.2 10h7.6a1.6 1.6 0 0 1 1.6 1.6v2.8a1.6 1.6 0 0 1-1.6 1.6H8.2a1.6 1.6 0 0 1-1.6-1.6v-2.8A1.6 1.6 0 0 1 8.2 10z'
    ],
    ['d', disque(12, 3.6, 1.6)],
    ['l', 'M9.6 13h.01M14.4 13h.01']
  ],
  apparence: [
    [
      'p',
      'M12 2.8a9.2 9.2 0 1 0 0 18.4c1.7 0 2.3-1.2 1.8-2.4-.6-1.5.3-2.8 2-2.8h2.1a3.5 3.5 0 0 0 3.3-3.9C20.7 6.8 17 2.8 12 2.8z'
    ],
    ['s', disque(7.2, 11.8, 1.6)],
    ['d', disque(10.2, 7.3, 1.6)],
    ['s', disque(15.3, 7.6, 1.6)]
  ]
}
