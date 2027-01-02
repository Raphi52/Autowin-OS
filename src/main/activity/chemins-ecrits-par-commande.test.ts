import { describe, expect, it } from 'vitest'
import {
  cheminsEcritsParCommande,
  dossierApresCommande,
  scriptsLances
} from './chemins-ecrits-par-commande'
import { COMMANDE_CONV_932, COMMANDE_CONV_933 } from './commandes-ecriture-2026-10-13.fixture'

const DEPOT = 'D:\\AutoWinOS'
const ecrits = (commande: string, dossier = DEPOT): string[] =>
  cheminsEcritsParCommande(commande, dossier, 'win32')

describe('cheminsEcritsParCommande — les deux commandes réelles du 2026-10-13', () => {
  it('conv-932 : `prettier --write` nomme le test ; eslint sans --fix, tsc et /dev/null ne nomment rien', () => {
    expect(ecrits(COMMANDE_CONV_932, 'C:\\ailleurs')).toEqual([
      'D:\\AutoWinOS\\src\\main\\git\\githooks-pre-push.test.ts'
    ])
  })

  it('conv-933 : `cat >>` et `sed -i` nomment le test une fois ; le corps du here-document n’est pas lu', () => {
    // Le corps contient `=>`, `|`, des guillemets et des chemins : aucun n'est une redirection.
    expect(ecrits(COMMANDE_CONV_933)).toEqual([
      'D:\\AutoWinOS\\src\\main\\providers\\relance-auto-moteur.test.ts'
    ])
  })
})

describe('cheminsEcritsParCommande — formes d’écriture reconnues', () => {
  it.each([
    ['echo a > notes.md', ['notes.md']],
    ['echo a >> notes.md', ['notes.md']],
    ['echo a 2> erreurs.log', ['erreurs.log']],
    ['npm test &> sortie.log', ['sortie.log']],
    ['printf x >| force.txt', ['force.txt']],
    ['echo a | tee -a journal.txt copie.txt', ['journal.txt', 'copie.txt']],
    ["sed -i.bak -e 's/a/b/' src/a.ts src/b.ts", ['src/a.ts', 'src/b.ts']],
    ["sed --in-place 's/a/b/' src/a.ts", ['src/a.ts']],
    ['npx prettier -w src/a.ts', ['src/a.ts']],
    ['npx prettier --config .prettierrc --write src/a.ts', ['src/a.ts']],
    ['node node_modules/prettier/bin/prettier.cjs --write src/a.ts', ['src/a.ts']],
    ['npx eslint --fix --max-warnings 0 src/a.ts', ['src/a.ts']],
    ['npx eslint src/a.ts -o rapport.json', ['rapport.json']],
    ['FORCE_COLOR=0 timeout 60 npx prettier --write src/a.ts', ['src/a.ts']],
    ['cat > "dossier avec espace/a.ts" <<EOF\nx > y\nEOF', ['dossier avec espace/a.ts']],
    ['cd src && echo a > a.ts', ['src/a.ts']]
  ])('%s', (commande, attendus) => {
    expect(ecrits(commande)).toEqual(
      attendus.map((chemin) => `${DEPOT}\\${chemin.replaceAll('/', '\\')}`)
    )
  })
})

describe('cheminsEcritsParCommande — ce qui n’est PAS une écriture nommée', () => {
  it.each([
    ['lecture et tests', 'cat src/a.ts; npx vitest run src/a.test.ts 2>&1 | tail -5'],
    ['prettier sans --write', 'npx prettier --check src/a.ts'],
    ['eslint sans --fix', 'npx eslint src/a.ts'],
    ['sed sans -i', 'sed -n 5,13p src/a.ts'],
    ['redirection vers un descripteur', 'npm test 2>&1 >&2'],
    ['opérateurs entre guillemets', `echo "a > b.ts" 'c >> d.ts'`],
    ['cible issue d’une expansion', 'echo a > "$FICHIER"; echo b > $(mktemp); echo c > ~/x.ts'],
    ['glob', 'npx prettier --write "src/**/*.ts"'],
    ['périphériques', 'npm test >/dev/null 2>NUL'],
    ['commentaire', 'ls # echo a > a.ts'],
    ['here-document sans redirection', "node - <<'EOF'\nconsole.log(a > b)\nEOF"]
  ])('%s', (_cas, commande) => {
    expect(ecrits(commande)).toEqual([])
  })

  it('Git Bash : `/c/...` et un chemin absolu Windows sont rendus tels quels, hors du dépôt compris', () => {
    expect(ecrits('echo a > /c/temp/x.txt; echo b > D:/AutoWinOS/y.ts')).toEqual([
      'C:\\temp\\x.txt',
      'D:\\AutoWinOS\\y.ts'
    ])
  })

  it('sous un système POSIX, `/d/...` reste un chemin POSIX', () => {
    expect(cheminsEcritsParCommande('echo a > /d/x.ts; echo b > y.ts', '/depot', 'linux')).toEqual([
      '/d/x.ts',
      '/depot/y.ts'
    ])
  })
})

describe('dossierApresCommande — où le terminal reste après la commande', () => {
  it.each([
    ['cd outils && ls', DEPOT + '\\outils'],
    ['cd outils; cd sous; ls', DEPOT + '\\outils\\sous'],
    ['cd "$DOSSIER" && ls', DEPOT],
    ['(cd outils && npx prettier -w a.ts); ls', DEPOT],
    ['cd outils; (cd sous; (cd fond)); ls', DEPOT + '\\outils'],
    ['ls', DEPOT]
  ])('%s', (commande, attendu) => {
    expect(dossierApresCommande(commande, DEPOT, 'win32')).toBe(attendu)
  })

  it('le `cd` d’un sous-terminal ne déplace pas ce qui le suit', () => {
    expect(
      cheminsEcritsParCommande('(cd outils && echo a > a.ts); echo b > b.ts', DEPOT, 'win32')
    ).toEqual([DEPOT + '\\outils\\a.ts', DEPOT + '\\b.ts'])
  })
})

describe('scriptsLances — les scripts node ou python qu’une commande lance', () => {
  const lances = (commande: string): ReturnType<typeof scriptsLances> =>
    scriptsLances(commande, DEPOT, 'win32')

  it.each([
    ['cd /d/AutoWinOS; npx prettier -w a.ts; node outils/r.mjs src/', ['outils\\r.mjs']],
    ['python outils/p.py src/a.ts', ['outils\\p.py']],
    ['cd outils && python3 -u p.py', ['outils\\p.py']],
    ['py -3 p.py; npx tsx q.ts src/a.ts', ['p.py', 'q.ts']],
    ['node --import tsx q.mts', ['q.mts']],
    ["cat > r.mjs <<'E'\nx\nE\nnode r.mjs", ['r.mjs']]
  ])('fichier : %s', (commande, attendus) => {
    expect(lances(commande)).toEqual({
      dansLaCommande: false,
      fichiers: attendus.map((chemin) => DEPOT + '\\' + chemin)
    })
  })

  it.each([
    'node -e "x()" a.js',
    'python -c "x()"',
    "python - <<'E'\nx()\nE",
    "node --input-type=module <<'E'\nx()\nE"
  ])('porté par la commande : %s', (commande) => {
    expect(lances(commande)).toEqual({ dansLaCommande: true, fichiers: [] })
  })

  it.each([
    'npx vitest run src/a.test.ts',
    'node node_modules/prettier/bin/prettier.cjs --write src/a.ts',
    'python -m pytest a.py',
    'grep -n x src/a.mjs',
    'echo "node r.mjs"'
  ])('aucun script : %s', (commande) => {
    expect(lances(commande)).toEqual({ dansLaCommande: false, fichiers: [] })
  })
})
