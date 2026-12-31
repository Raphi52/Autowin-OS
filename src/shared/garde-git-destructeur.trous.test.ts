import { describe, expect, it } from 'vitest'
import { refusGitDestructeur } from './garde-git-destructeur'

const REMISE = /pile de remises de côté est partagée/
const EFFACEMENT = /Effacement du travail en cours refusé/
const FORMATAGE = /Reformatage de tout le dépôt refusé/

/** Chaque geste refusé a son jumeau permis : la garde ne doit ni laisser passer, ni gêner le travail. */
describe('les gestes git qui portent sur tout le dossier', () => {
  it.each([
    ['git reset --hard', EFFACEMENT],
    ['git -C D:/depot reset --hard HEAD~1', EFFACEMENT],
    ['git -c core.x=y --no-pager reset --hard', EFFACEMENT],
    ['git checkout .', EFFACEMENT],
    ['git checkout HEAD -- .', EFFACEMENT],
    ['git restore :/', EFFACEMENT],
    ['git restore *', EFFACEMENT],
    ['git clean -fd', EFFACEMENT],
    ['git clean -xdf', EFFACEMENT],
    ['git stash', REMISE],
    ['git stash pop', REMISE],
    ['git stash drop stash@{0}', REMISE]
  ])('refusé : %s', (commande, raison) => {
    expect(refusGitDestructeur(commande)).toMatch(raison)
  })

  it.each([
    '',
    '   ',
    'git',
    'git -C D:/depot',
    'git reset --soft HEAD~1',
    'git checkout HEAD -- src/a.ts',
    'git checkout',
    'git restore src/a.ts',
    'git log -S "reset --hard"',
    'git clean -n -fd',
    'git clean --dry-run -f',
    'git clean -d',
    'git stash list',
    'git stash show -p',
    'git -C reset --hard'
  ])('permis : %s', (commande) => {
    expect(refusGitDestructeur(commande)).toBeUndefined()
  })

  it('une commande absente ne fait pas tomber la garde', () => {
    expect(refusGitDestructeur(undefined as never)).toBeUndefined()
  })
})

describe('le reformatage de tout le dépôt', () => {
  it.each([
    'prettier --write .',
    'prettier -w src',
    'npx prettier --write "src/**/*.ts"',
    'npx -y prettier@3 --write .',
    'npx prettier --write src/a.ts src',
    // La valeur d’une option, ou d’une redirection, ne cache pas la cible qui la suit.
    'npx prettier --config a.json --write .',
    'npx prettier --write > sortie.txt src',
    'npx prettier --write >sortie.txt src',
    'npm run format',
    'npm run-script format',
    'npm --silent run format',
    'yarn format',
    'pnpm format',
    'pnpm run format',
    'C:/outils/npm.cmd run format'
  ])('refusé : %s', (commande) => {
    expect(refusGitDestructeur(commande)).toMatch(FORMATAGE)
  })

  it.each([
    'prettier --check .',
    'prettier .',
    'npx prettier --write src/a.ts src/b.tsx',
    'npx prettier --config prettierrc --write src/a.ts',
    'npx prettier --write src/a.ts >/dev/null 2>&1',
    'npx prettier --write src/a.ts > journal',
    'npx prettier --write src/a.ts 2> journal',
    'npx vitest run format',
    'npx',
    'npm format',
    'npm',
    'npm run typecheck',
    'yarn',
    'yarn run test'
  ])('permis : %s', (commande) => {
    expect(refusGitDestructeur(commande)).toBeUndefined()
  })
})

describe('la commande se trouve où qu’elle se cache', () => {
  it.each([
    'cd src && git stash',
    'echo a; git stash',
    'echo a | xargs git stash',
    'A=1 B=2 git stash',
    'sudo git stash',
    'sudo -u moi git stash',
    'sudo -i git stash',
    'env A=1 git stash',
    'timeout 30 git stash',
    'timeout -k 5s 30s git stash',
    'nohup nice -n 5 git stash',
    'bash -c "git stash"',
    'cmd /c git stash',
    'powershell -NoProfile -Command "git stash"',
    'eval "git stash"',
    '"C:\\Program Files\\Git\\git.exe" stash',
    'echo $(git stash)',
    'echo "$(git stash)"',
    'echo `git stash`',
    'echo $(echo $(git stash))',
    '(git stash)',
    '{ git stash; }',
    'git status\ngit stash',
    // Écriture bancale : la lecture prudente prend le relais.
    'echo $(git status ; git stash',
    'echo "jamais fermé ; git stash'
  ])('refusé : %s', (commande) => {
    expect(refusGitDestructeur(commande)).toMatch(REMISE)
  })

  it.each([
    'echo "git stash"',
    "echo 'a; git stash pop'",
    "echo '$(git stash)'",
    'git commit -m "a; git stash"',
    'grep -o "x\\|git stash" notes.md',
    'echo "a \\" ; git stash"',
    'A=1',
    'sudo',
    'sudo -u',
    'bash',
    'bash script.sh',
    'bash -c',
    'echo $(date)',
    'echo ``'
  ])('permis : %s', (commande) => {
    expect(refusGitDestructeur(commande)).toBeUndefined()
  })

  it('des commandes emboîtées très profond restent lues, sans refuser une simple mention', () => {
    const emboite = (fois: number, coeur: string): string =>
      fois === 0 ? coeur : `echo $(${emboite(fois - 1, coeur)})`
    for (const fois of [1, 4, 5])
      expect(refusGitDestructeur(emboite(fois, 'echo a; git stash')), `${fois}`).toMatch(REMISE)
    // Jusqu’à quatre étages, les guillemets sont lus ; au-delà, dans le doute, la garde refuse.
    expect(refusGitDestructeur(emboite(4, "echo 'a; git stash pop'"))).toBeUndefined()
    expect(refusGitDestructeur(emboite(5, "echo 'a; git stash pop'"))).toMatch(REMISE)
  })
})
