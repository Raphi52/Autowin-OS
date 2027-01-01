import { describe, expect, it } from 'vitest'
import { refusSuiteEntiere, suiteDemandeeParLUtilisateur } from './garde-suite-entiere-scout'

/**
 * La même règle, appelée directement : chaque refus a sa commande jumelle, à un mot près, qui passe.
 */
const refuse = (commande: string, phase = 'build', demandee?: () => boolean): boolean =>
  refusSuiteEntiere(commande, phase, demandee) !== undefined

describe('la suite entière, refusée quelle que soit la façon de la lancer', () => {
  it.each([
    // Ce qui précède la commande ne la cache pas ; ce qu'elle vise la rend permise.
    ['CI=1 time npx vitest', 'CI=1 time npx vitest run a.test.ts'],
    ['if true; then npm test; fi', 'if true; then npm test -- a.test.ts; fi'],
    ['npx --yes vitest run', 'npx --yes vitest run a.test.ts'],
    ['bunx jest', 'bunx jest a.test.ts'],
    ['npm run test', 'npm run build'],
    ['yarn t', 'yarn test -t a.test.ts b.test.ts'],
    ['pnpm exec vitest', 'pnpm exec vitest a.test.ts'],
    ['bash lancer-tests.sh', 'bash autre.sh'],
    ['./run-tests.sh', './run-tests.sh tests/a'],
    ['pwsh -File lancer-tests.ps1 -Processus 4', 'pwsh -File lancer-tests.ps1 -Cible a'],
    ['pwsh lancer-tests.ps1', 'pwsh lancer-tests.ps1 -Liste'],
    // La valeur d'une option n'est pas un fichier visé.
    ['npx vitest run -t nom', 'npx vitest run -t nom a.test.ts'],
    ['npx vitest --reporter dot', 'npx vitest --reporter dot a.test.ts'],
    ['vitest watch', 'vitest watch a.test.ts'],
    ['npx vitest', 'npx vitest --help'],
    ['echo a || npm test', 'echo a | npm test'],
    ['x=$(npm test)', 'x=$(npm test -- a.test.ts)'],
    // La borne : 120 s passent, une de plus non.
    ['timeout 121 npm test', 'timeout 120 npm test'],
    ['timeout 3m npm test', 'timeout 2m npm test'],
    ['timeout 1h npm test', 'timeout 1.5m npm test'],
    ['timeout 1d npm test', 'timeout 90s npm test'],
    ['timeout -k 5 200 npm test', 'timeout -k 5 100 npm test'],
    ['timeout -k 200 200 npm test', 'timeout -k 200 100 npm test'],
    ['timeout --foreground 200 npm test', 'timeout --foreground 100 npm test'],
    ['timeout x npm test', 'timeout 5 npm test']
  ])('refuse « %s », laisse « %s »', (entiere, permise) => {
    expect(refuse(entiere)).toBe(true)
    expect(refuse(permise)).toBe(false)
  })
  it.each([
    '',
    '   ',
    'FOO=1',
    'timeout',
    'timeout -k',
    'pwsh',
    'bash',
    'npx',
    'npm',
    'npm run',
    ';;'
  ])('une commande incomplète ne lance rien : « %s »', (commande) => {
    expect(refuse(commande, 'scout')).toBe(false)
  })
  it('le lint de tout le dépôt n’est refusé qu’au scout', () => {
    for (const lint of ['npm run lint', 'npx eslint', 'npx eslint .', 'npx eslint -f json']) {
      expect(refuse(lint, 'scout')).toBe(true)
      expect(refuse(lint, 'build')).toBe(false)
    }
    expect(refuse('npx eslint -f json src/a.ts', 'scout')).toBe(false)
  })
  it('la demande de l’utilisateur lève le refus, et n’est lue que s’il y a un refus', () => {
    expect(refuse('npm test', 'build', () => true)).toBe(false)
    let lectures = 0
    const lire = (): boolean => {
      lectures++
      return false
    }
    expect(refuse('npm run build', 'build', lire)).toBe(false)
    expect(lectures).toBe(0)
    expect(refuse('npm test', 'build', lire)).toBe(true)
    expect(lectures).toBe(1)
  })
})

describe('la demande de l’utilisateur lue dans le journal des saisies', () => {
  const ligne = (champs: Record<string, unknown>): string => JSON.stringify(champs)
  const demande = { conversationId: 'a', ts: 1, texte: 'lance la suite entière' }
  it.each<[string, string[], boolean]>([
    ['le fil l’a demandée', [ligne(demande)], true],
    ['une ligne abîmée n’efface pas les autres', ['{', ligne(demande), ''], true],
    ['un autre fil', [ligne({ ...demande, conversationId: 'b' })], false],
    ['un envoi automatique', [ligne({ ...demande, origine: 'auto' })], false],
    ['une ligne sans texte', [ligne({ conversationId: 'a', ts: 1 })], false],
    ['une consigne seule, sans message avant', [ligne({ ...demande, voie: 'orientation' })], true],
    [
      'demandée, puis un nouveau message l’a remplacée',
      [ligne(demande), ligne({ conversationId: 'a', ts: 2, texte: 'corrige le menu' })],
      false
    ],
    [
      'une première saisie d’une autre heure n’est pas la sienne',
      [
        ligne({ ...demande, conversationId: 'neuf' }),
        ligne({ conversationId: 'a', saisieConversationId: 'neuf', saisieTs: 2 })
      ],
      false
    ]
  ])('%s', (_nom, lignes, attendu) => {
    expect(suiteDemandeeParLUtilisateur(lignes.join('\n'), 'a')).toBe(attendu)
  })
})
