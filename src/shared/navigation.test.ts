import { describe, expect, it } from 'vitest'
import { APP_DESTINATIONS, normalizeDestination, resolveAppLocation } from './navigation'

describe('registre canonique des destinations Autowin', () => {
  it('expose les domaines produit, Accueil en tete', () => {
    expect(APP_DESTINATIONS.map(({ id }) => id)).toEqual([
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
      'settings'
    ])
  })

  // L'écran Équipe n'existe plus : les fils des collègues et leurs demandes vivent dans le chat. Un
  // onglet mémorisé sur `equipe`, ou un agent qui dit « Équipe », y aboutit, et la réponse ne le
  // marque pas « non compris » comme une destination inconnue.
  it.each(['equipe', 'Équipe', 'équipe'])('« %s » mène au chat', (nom) => {
    expect(normalizeDestination(nom)).toBe('chat')
    expect(resolveAppLocation(nom)).toEqual({ destination: 'chat' })
  })

  // L'ancien écran Tickets : ses tickets externes sont l'onglet « Tickets » du Board, sa
  // veille « Autowin OS » un bloc de Maintenance. Ses noms mènent là, pas en silence sur le chat.
  it.each([
    ['tickets', { destination: 'besoins', section: 'tickets' }],
    ['Tickets', { destination: 'besoins', section: 'tickets' }],
    ['ticket', { destination: 'besoins', section: 'tickets' }],
    ['work items', { destination: 'besoins', section: 'tickets' }],
    ['veille', { destination: 'tests' }]
  ])('« %s » mène à la nouvelle place des tickets', (nom, attendu) => {
    expect(resolveAppLocation(nom)).toEqual(attendu)
  })

  // Sans ces noms, « va sur la recherche du board » retomberait en silence sur le chat.
  it.each(['recherche du board', 'Recherche board', 'board search'])(
    '« %s » ouvre l’onglet Recherche du Board',
    (nom) => {
      expect(resolveAppLocation(nom)).toEqual({ destination: 'besoins', section: 'recherche' })
    }
  )

  it.each([
    ['chat', 'chat'],
    ['home', 'accueil'],
    ['dashboard', 'accueil'],
    ['memory', 'knowledge'],
    ['graph', 'knowledge'],
    ['brain', 'knowledge'],
    ['agent-studio', 'workflows'],
    ['agent studio', 'workflows'],
    ['agents', 'workflows'],
    ['workflow', 'workflows'],
    ['workflows', 'workflows'],
    ['run', 'workflows'],
    ['runs', 'workflows'],
    ['roles', 'settings'],
    ['models', 'settings'],
    ['router', 'settings'],
    ['routage', 'settings'],
    ['capabilities', 'settings'],
    ['skills', 'settings'],
    ['hooks', 'settings'],
    ['tools', 'settings'],
    ['behaviour', 'settings'],
    ['behavior', 'settings'],
    ['observatoire', 'observatory'],
    ['remote-agents', 'agents-distants'],
    ['agents distants', 'agents-distants'],
    ['prompt-load', 'observatory'],
    ['tasks', 'task-manager'],
    ['scheduler', 'task-manager'],
    // Les anciens libellés de la vue Board.
    ['Carte du projet', 'besoins'],
    ['carte-du-projet', 'besoins']
  ] as const)('normalise %s vers %s', (input, expected) => {
    expect(normalizeDestination(input)).toBe(expected)
  })

  it('ouvre le Board par son nom affiché comme par ses anciens noms', () => {
    expect(resolveAppLocation('Board')).toEqual({ destination: 'besoins' })
    expect(resolveAppLocation('carte du projet')).toEqual({ destination: 'besoins' })
    expect(resolveAppLocation('besoins')).toEqual({ destination: 'besoins' })
  })

  it('replie une destination inconnue sur Chat plutôt que sur une vue vide', () => {
    expect(normalizeDestination('vue-inconnue')).toBe('chat')
  })

  it.each([
    // Routage vit dans Settings : rôles et modèles y aboutissent aussi.
    ['router', { destination: 'settings', section: 'routing' }],
    ['routeur', { destination: 'settings', section: 'routing' }],
    ['routage', { destination: 'settings', section: 'routing' }],
    ['roles', { destination: 'settings', section: 'routing' }],
    ['models', { destination: 'settings', section: 'routing' }],
    ['capabilities', { destination: 'settings', section: 'capabilities' }],
    // Une section par registre : chaque nom ouvre SON registre.
    ['skills', { destination: 'settings', section: 'capabilities' }],
    ['hooks', { destination: 'settings', section: 'hooks' }],
    ['gates', { destination: 'settings', section: 'gates' }],
    ['mods', { destination: 'settings', section: 'mods' }],
    ['plugins', { destination: 'settings', section: 'mods' }],
    ['tools', { destination: 'settings', section: 'tools' }],
    ['behaviour', { destination: 'settings', section: 'behaviour' }],
    ['agent-studio', { destination: 'workflows' }],
    ['agent studio', { destination: 'workflows' }],
    ['agents', { destination: 'workflows' }],
    ['workflows', { destination: 'workflows' }],
    ['workflow', { destination: 'workflows' }],
    ['run', { destination: 'workflows' }],
    ['runs', { destination: 'workflows' }]
  ] as const)('préserve la sous-section visée par l’alias %s', (input, expected) => {
    expect(resolveAppLocation(input)).toEqual(expected)
  })
})
