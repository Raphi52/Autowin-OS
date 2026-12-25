import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { decouperHeredocs } from './heredocs'
import {
  cibleDEcritureDansLeDepot,
  copieAvantLEcriture,
  moduleCopieALaDemande,
  type AppelVuParLeControle,
  type IoCopieALaDemande
} from './copie-a-la-demande'

/**
 * LA COPIE S'OUVRE À LA PREMIÈRE ÉCRITURE DANS LE CODE. Rapport de défaut : un fil neuf ouvert par
 * « resume cette video » annonçait « Ce fil travaille maintenant dans sa propre copie », alors que
 * le tour n'écrivait rien dans le code. Ici, ce que le contrôle compte comme une écriture.
 */
const depot = path.resolve('/depot')
const ignores = [path.join(depot, 'node_modules'), path.join(depot, '.autowin-data')]
const io = {
  path,
  windows: false,
  decoupeHeredocs: decouperHeredocs,
  estIgnore: (chemin: string) =>
    ignores.some((d) => chemin === d || chemin.startsWith(d + path.sep))
}
const appel = (
  outil: string,
  entree: Partial<AppelVuParLeControle> = {}
): AppelVuParLeControle => ({
  outil,
  chemin: '',
  shell: '',
  cwd: depot,
  ...entree
})
const cible = (a: AppelVuParLeControle): string | undefined =>
  cibleDEcritureDansLeDepot(a, depot, io)

describe('cibleDEcritureDansLeDepot — les outils d’édition', () => {
  it('une édition dans le code du dépôt est une écriture', () => {
    expect(cible(appel('Edit', { chemin: path.join(depot, 'src/a.ts') }))).toBe(
      path.join(depot, 'src/a.ts')
    )
    expect(cible(appel('Write', { chemin: 'src/neuf.ts' }))).toBe(path.join(depot, 'src/neuf.ts'))
  })

  it('hors du dépôt, ou dans ce que git ignore (données de l’app, dépendances) : rien à isoler', () => {
    expect(cible(appel('Write', { chemin: path.resolve('/tmp/resume.md') }))).toBeUndefined()
    expect(
      cible(appel('Write', { chemin: path.join(depot, '.autowin-data/autowin-os/x.json') }))
    ).toBeUndefined()
    expect(
      cible(appel('Edit', { chemin: path.join(depot, 'node_modules/a/index.js') }))
    ).toBeUndefined()
  })

  it('une lecture n’est jamais une écriture', () => {
    expect(cible(appel('Read', { chemin: path.join(depot, 'src/a.ts') }))).toBeUndefined()
    expect(cible(appel('Grep', { chemin: path.join(depot, 'src') }))).toBeUndefined()
  })
})

describe('cibleDEcritureDansLeDepot — le terminal', () => {
  it.each([
    ['git log --oneline -5 && git status --short'],
    ['grep -rn "copie" src | head -20'],
    ['sed -n 1,80p src/a.ts'],
    ['cat src/a.ts > /tmp/a.txt'],
    ['node scripts/transcrire.mjs https://exemple.test/video 2>&1'],
    ['npx vitest run src/a.test.ts'],
    ['npm run typecheck'],
    ['git stash list'],
    ['echo fini > /dev/null'],
    ['mkdir -p /tmp/sortie && cp src/a.ts /tmp/sortie/'],
    // conv-2680 (2026-12-17) : le dossier partagé en retard sur ce que le fil venait de publier ne
    // pouvait pas avancer ; l'utilisateur a relancé son app trois fois sans voir son dock.
    ['git merge --ff-only origin/main 2>&1 | tail -2; git status -sb | head -6'],
    ['git -c merge.autoStash=false -C . merge --ff-only origin/main'],
    ['git merge --ff-only @{u}']
  ])('commande qui n’écrit pas dans le code : %s', (shell) => {
    expect(cible(appel('Bash', { shell }))).toBeUndefined()
  })

  it.each([
    ['echo x > src/a.ts', 'src/a.ts'],
    ["cat >> notes.md <<'EOF'", 'notes.md'],
    ['sed -i "s/a/b/" src/a.ts', 'src/a.ts'],
    ['rm -f src/vieux.ts', 'src/vieux.ts'],
    ['mv src/a.ts src/b.ts', 'src/a.ts'],
    ['cp /tmp/a.ts src/a.ts', 'src/a.ts'],
    ['git commit -m "fix" -- src/a.ts', '.'],
    ['git -C . add -A', '.'],
    ['git merge origin/main', '.'],
    ['git merge --ff-only ma-branche', '.'],
    ['git merge --ff-only --autostash origin/main', '.'],
    ['git pull --ff-only', '.'],
    ['npm install left-pad', 'package.json'],
    ['npx prettier --write src/a.ts', 'src/a.ts'],
    ['grep x src | tee rapport.txt', 'rapport.txt'],
    ['cd src && touch neuf.ts', 'src/neuf.ts']
  ])('commande qui écrit dans le code : %s', (shell, vise) => {
    expect(cible(appel('Bash', { shell }))).toBe(path.resolve(depot, vise))
  })

  it.each([
    ["node --input-type=module <<'EOF'\nconst f = (x) => x.endsWith('.ts')\nEOF"],
    ["python3 - <<'PY'\nprint(a > b)\nPY"],
    ["cat > /tmp/script.mjs <<'EOF'\nconst f = (x) => x.endsWith('.ts')\nEOF\nnode /tmp/script.mjs"]
  ])(
    'le corps d’un heredoc de code (JavaScript ou Python) n’est pas du shell : cas %#',
    (shell) => {
      expect(cible(appel('Bash', { shell }))).toBeUndefined()
    }
  )

  it.each([
    ["bash <<'EOF'\necho x > src/a.ts\nEOF", 'src/a.ts'],
    ["cat <<'EOF' | sh\necho x > src/b.ts\nEOF", 'src/b.ts'],
    ["cat > src/d.ts <<'EOF'\nconst f = (x) => x\nEOF", 'src/d.ts'],
    ['echo a => src/c.ts', 'src/c.ts'],
    ["cat > /tmp/s.sh <<'EOF'\necho x > src/e.ts\nEOF\nbash /tmp/s.sh", 'src/e.ts'],
    ["cat > /tmp/run.ts <<'EOF'\n#!/bin/bash\necho x > src/f.ts\nEOF\nbash /tmp/run.ts", 'src/f.ts']
  ])('une vraie écriture reste vue, même à côté d’une flèche : cas %#', (shell, vise) => {
    expect(cible(appel('Bash', { shell }))).toBe(path.resolve(depot, vise))
  })

  it('PowerShell : les cmdlets d’écriture, chemin nommé ou en premier', () => {
    expect(cible(appel('PowerShell', { shell: 'Set-Content -Path src/a.ts -Value "x"' }))).toBe(
      path.join(depot, 'src/a.ts')
    )
    expect(
      cible(appel('PowerShell', { shell: 'New-Item -ItemType Directory -Path /tmp/x' }))
    ).toBeUndefined()
    expect(
      cible(appel('PowerShell', { shell: 'Get-Content src/a.ts | Select-String x' }))
    ).toBeUndefined()
  })

  // Rapport de défaut : un script PowerShell a réécrit un fichier du dépôt par une variable, sans
  // ouvrir la copie ; la suite du travail est partie dans la copie, le dépôt ne compilait plus.
  it.each([
    ["$f = 'src/a.ts'\nSet-Content -Path $f -Value $c -NoNewline", 'src/a.ts'],
    ["$f = 'src/a.ts'\n(Get-Content $f) -replace 'a','b' | Set-Content $f", 'src/a.ts'],
    ["$f = 'src/a.ts'\n$c | Out-File -FilePath $f -Encoding utf8", 'src/a.ts'],
    [
      "$path = 'src/a.cs'\n$content = @'\n// l'export : une ligne par dossier\nvar l = items.Where(i => i.Ok);\n'@\n[System.IO.File]::WriteAllText($path, $content, [System.Text.UTF8Encoding]::new($true))",
      'src/a.cs'
    ],
    ['[IO.File]::WriteAllText("$PWD/src/b.ts", $c)', 'src/b.ts'],
    ["[IO.File]::Copy('/tmp/a.ts', 'src/c.ts', $true)", 'src/c.ts'],
    ["$xml.Save('src/app.csproj')", 'src/app.csproj'],
    ["$dir = 'src'\ncd $dir\nNew-Item -ItemType File neuf.ts", 'src/neuf.ts'],
    ["@'\nSet-Content src/d.ts x\n'@ | iex", 'src/d.ts']
  ])('PowerShell : une écriture par variable ou par .NET est vue : cas %#', (shell, vise) => {
    expect(cible(appel('PowerShell', { shell }))).toBe(path.resolve(depot, vise))
  })

  it('une cible illisible lancée depuis le code compte comme une écriture dans le code', () => {
    expect(cible(appel('PowerShell', { shell: 'Set-Content $inconnu x' }))).toBe(depot)
    expect(cible(appel('Bash', { shell: 'echo x > "$SORTIE"' }))).toBe(depot)
    expect(cible(appel('Bash', { shell: 'rm -f src/*.tmp' }))).toBe(path.join(depot, 'src'))
  })

  it.each([
    ["$f = 'src/a.ts'\nGet-Content $f | Select-String x"],
    ["$t = Join-Path $env:TEMP 'x.txt'\nSet-Content $t x"],
    ['git fetch 2>$null'],
    ['Get-ChildItem | Out-File $env:TEMP\\liste.txt'],
    ['D=$(mktemp -d) && echo x > "$D/a"'],
    ['echo x > "$TMPDIR/a"'],
    ['T=$(cygpath -m "$TEMP")/juge && rm -rf "$T" && mkdir -p "$T/main"'],
    ['T=$(cat /tmp/judge_T.txt); lune run bancs/a > $T/a.log'],
    ['T=$(cygpath -m "$TEMP")/juge; F="$T/main/a.luau"; cp "$T/a.orig" "$F"'],
    ['Set-Content /tmp/$nom x'],
    ["$c = @'\nrm -rf src\n'@\nWrite-Output $c"]
  ])('PowerShell ou sh : lecture, `$null` ou dossier temporaire, rien à isoler : %s', (shell) => {
    expect(cible(appel('PowerShell', { shell }))).toBeUndefined()
  })

  it('une cible illisible lancée hors du code (la copie, un dossier inconnu) ne compte pas', () => {
    const copie = path.join(depot, '.autowin-data/autowin-os/copies-de-taches/conv-1')
    expect(cible(appel('PowerShell', { shell: 'Set-Content $f x', cwd: copie }))).toBeUndefined()
    expect(cible(appel('Bash', { shell: 'cd "$AILLEURS" && echo x > "$f"' }))).toBeUndefined()
  })

  it('une commande lancée depuis un dossier ignoré (la copie elle-même) n’écrit pas dans le code', () => {
    const copie = path.join(depot, '.autowin-data/autowin-os/copies-de-taches/conv-1')
    expect(cible(appel('Bash', { shell: 'git commit -am x', cwd: copie }))).toBeUndefined()
    expect(cible(appel('Bash', { shell: `cd "${copie}" && rm src/a.ts` }))).toBeUndefined()
  })

  it('après un `cd` vers un dossier illisible, un chemin relatif ne compte plus dans le code', () => {
    // Mesuré : `cd "$LOCALAPPDATA/Temp/essai" && mkdir -p .agents` ouvrait la copie pour rien.
    expect(
      cible(appel('Bash', { shell: 'cd "$LOCALAPPDATA/Temp/essai" && mkdir -p .agents' }))
    ).toBeUndefined()
    expect(cible(appel('Bash', { shell: 'cd "$AILLEURS" && git commit -am x' }))).toBeUndefined()
    expect(cible(appel('Bash', { shell: 'cd "$AILLEURS" && npm install' }))).toBeUndefined()
    // Un chemin complet reste lu, où que la commande tourne.
    expect(
      cible(appel('Bash', { shell: `cd "$AILLEURS" && rm ${path.join(depot, 'src/a.ts')}` }))
    ).toBe(path.join(depot, 'src/a.ts'))
  })

  describe('un `cd` vers un dossier absent échoue : la suite tourne là où l’on était', () => {
    // Mesuré le 2026-11-20 (conv-2041, séquence 1171) : la copie du fil chef avait disparu, son
    // `cd` a échoué (« No such file or directory ») et le `;` a lancé le checkout dans le dossier
    // partagé, sorti de main. Le contrôle croyait la commande dans la copie et l'a laissée passer ;
    // le lot suivant (conv-2055) est mort au lancement sur `git rev-parse refs/heads/HEAD`.
    const copieDisparue = path.resolve('/ailleurs/copies-de-taches/conv-2041')
    const copieOuverte = path.resolve('/ailleurs/copies-de-taches/conv-9')
    const existants = new Set([depot, path.join(depot, 'src'), copieOuverte])
    const surDisque = (a: AppelVuParLeControle): string | undefined =>
      cibleDEcritureDansLeDepot(a, depot, { ...io, existe: (c: string) => existants.has(c) })

    it('le rejeu exact de conv-2041 : le checkout vise le dossier partagé', () => {
      const shell =
        `cd "${copieDisparue}" && git status --short | head -3; ` +
        'git checkout --detach 3ed38f4 2>&1 | tail -1; ' +
        'git diff 4db0ca7 3ed38f4 -- src/a.cs | head -60'
      expect(surDisque(appel('Bash', { shell }))).toBe(depot)
    })

    it('PowerShell : un Set-Location raté laisse l’écriture dans le code', () => {
      const shell = `Set-Location "${copieDisparue}"; Set-Content src/a.ts x`
      expect(surDisque(appel('PowerShell', { shell }))).toBe(path.join(depot, 'src/a.ts'))
    })

    it('contrôle négatif : vers un dossier qui existe, la commande part bien ailleurs', () => {
      const shell = `cd "${copieOuverte}" && git status; git checkout --detach 3ed38f4`
      expect(surDisque(appel('Bash', { shell }))).toBeUndefined()
      expect(surDisque(appel('Bash', { shell: 'cd src && touch neuf.ts' }))).toBe(
        path.join(depot, 'src/neuf.ts')
      )
    })

    it('un dossier créé plus tôt dans la même commande compte comme présent', () => {
      const essai = path.resolve('/tmp/essai-autowin')
      expect(
        surDisque(appel('Bash', { shell: `mkdir -p "${essai}" && cd "${essai}" && touch a.txt` }))
      ).toBeUndefined()
      expect(
        surDisque(appel('Bash', { shell: `mkdir -p "${essai}/x/y" && cd "${essai}/x"; touch b` }))
      ).toBeUndefined()
    })
  })

  // Un fil devait commiter six fichiers finis, qui bloquaient l'entrée du travail d'un autre. Le contrôle
  // l'a renvoyé dans une copie ouverte sur une photo contenant déjà ces fichiers : rien n'en sortait.
  describe('ranger des fichiers nommés, déjà modifiés dans le dossier partagé', () => {
    const modifies = new Set(
      ['src/a.ts', 'src/b.css', 'src/neuf.ts'].map((f) => path.join(depot, f))
    )
    const juger = (shell: string): string | undefined =>
      cibleDEcritureDansLeDepot(appel('Bash', { shell }), depot, {
        ...io,
        modifie: (c: string) => modifies.has(c)
      })

    it.each([
      ['git commit -m "fix" -- src/a.ts'],
      ['git commit -m "sans -a ni --amend" -- src/a.ts 2>&1 | tail -3'],
      ['git -C . commit -qm "fix" -- src/a.ts src/b.css'],
      ['git commit --file=/tmp/msg.txt -- src/a.ts'],
      ['F="src/a.ts src/b.css"\ngit commit -F /tmp/msg.txt -- $F; echo "exit $?"'],
      ['cd src && git commit -m x -- a.ts'],
      ['git add src/neuf.ts && git commit -m x -- src/neuf.ts']
    ])('passe : %s', (shell) => {
      expect(juger(shell)).toBeUndefined()
    })

    it.each([
      ['aucun chemin nommé', 'git commit -m x'],
      ['chemins sans `--`', 'git commit -m x src/a.ts'],
      ['balayage', 'git commit -am x -- src/a.ts'],
      ['index entier en plus', 'git commit -i -m x -- src/a.ts'],
      ['historique réécrit', 'git commit --amend -m x -- src/a.ts'],
      ['contrôles du commit sautés', 'git commit -n -m x -- src/a.ts'],
      ['contrôles du commit sautés, forme longue', 'git commit --no-verify -m x -- src/a.ts'],
      ['contrôles du commit débranchés', 'git -c core.hooksPath=/tmp commit -m x -- src/a.ts'],
      ['tout le dépôt', 'git commit -m x -- .'],
      ['un dossier', 'git commit -m x -- src'],
      ['un motif', "git commit -m x -- 'src/*.ts'"],
      ['un chemin magique de git', 'git commit -m x -- :/src/a.ts'],
      ['une variable inconnue', 'git commit -m x -- $AILLEURS'],
      ['un fichier sans modification ici', 'git commit -m x -- src/propre.ts'],
      ['un seul des deux modifié', 'git commit -m x -- src/a.ts src/propre.ts'],
      ['ajout de tout', 'git add -A'],
      ['ajout du dossier courant', 'git add .'],
      ['ajout sans chemin', 'git add']
    ])('reste une écriture dans le code — %s', (_cas, shell) => {
      expect(juger(shell)).toBe(depot)
    })

    it('ce qui suit le commit dans la même commande est toujours lu', () => {
      expect(juger('git commit -m x -- src/a.ts && rm src/b.css')).toBe(
        path.join(depot, 'src/b.css')
      )
    })
  })

  it('une commande enveloppée (`bash -lc`, `powershell -Command`, `cmd /c`) est lue de l’intérieur', () => {
    expect(cible(appel('Bash', { shell: 'bash -lc "echo x > src/b.ts"' }))).toBe(
      path.join(depot, 'src/b.ts')
    )
    expect(
      cible(
        appel('Bash', {
          shell: 'powershell -NoProfile -Command "Set-Content -Path src/c.ts -Value x"'
        })
      )
    ).toBe(path.join(depot, 'src/c.ts'))
    expect(cible(appel('Bash', { shell: 'cmd /c del src\\a.ts' }))).toBeDefined()
    expect(cible(appel('Bash', { shell: 'bash -lc "git status && cat src/a.ts"' }))).toBeUndefined()
  })
})

describe('cibleDEcritureDansLeDepot — chemins à la Git Bash sous Windows', () => {
  it('`/d/depot/src/a.ts` vise `D:\\depot\\src\\a.ts`', () => {
    const w = path.win32
    const ioWin = {
      path: w,
      windows: true,
      estIgnore: () => false,
      decoupeHeredocs: decouperHeredocs
    }
    expect(
      cibleDEcritureDansLeDepot(
        appel('Bash', { shell: 'echo x > /d/Depot/src/a.ts', cwd: 'C:\\ailleurs' }),
        'D:\\depot',
        ioWin
      )
    ).toBe('D:\\Depot\\src\\a.ts')
  })

  /*
   * conv-2474 (11/12/2026) : un /draft qui ne touchait pas au code lançait l'app d'un dépôt de
   * l'utilisateur sur le bureau caché en effaçant une variable d'environnement
   * (`Remove-Item Env:APP_SERVEUR`). Le contrôle y a lu le fichier `<dépôt>\Env:APP_SERVEUR`, a
   * refusé la commande et ouvert une copie de travail pour un tour de maquettes.
   */
  describe('un lecteur PowerShell (Env:, HKCU:, Variable:…) n’est pas un fichier du dépôt', () => {
    const w = path.win32
    const ioWin = {
      path: w,
      windows: true,
      estIgnore: () => false,
      decoupeHeredocs: decouperHeredocs
    }
    const depotWin = 'D:\\Depot'
    const cibleWin = (shell: string): string | undefined =>
      cibleDEcritureDansLeDepot(appel('Bash', { shell, cwd: depotWin }), depotWin, ioWin)

    it.each([
      [
        `powershell -NoProfile -Command "$env:APP_ETAT='C:\\Temp\\conv-2474\\accueil.json'; Remove-Item Env:APP_SERVEUR -ErrorAction SilentlyContinue; & powershell -NoProfile -File D:\\Outils\\scripts\\hdesk-lancer.ps1 -Id chat-conv-2474"`
      ],
      ['powershell -Command "Remove-Item -Path Env:\\APP_COMPTE"'],
      ['powershell -Command "Remove-Item HKCU:\\Software\\Essai -Recurse"'],
      ['powershell -Command "New-Item -Path Variable:essai -Value 1"']
    ])('n’écrit pas dans le code : %s', (shell) => {
      expect(cibleWin(shell)).toBeUndefined()
    })

    it('jumeau : un vrai fichier du dépôt reste une écriture, relatif ou absolu', () => {
      expect(cibleWin('powershell -Command "Remove-Item wwwroot\\charte.css"')).toBe(
        'D:\\Depot\\wwwroot\\charte.css'
      )
      expect(cibleWin('powershell -Command "Remove-Item D:\\Depot\\Env.cs"')).toBe(
        'D:\\Depot\\Env.cs'
      )
    })
  })
})

/** Le contrôle et l'app, simulés : l'app répond quand le contrôle a posé sa demande. */
function banc(reponseDeLApp: unknown | ((demande: unknown) => unknown)) {
  const fichiers = new Map<string, unknown>()
  let horloge = 0
  const conf = { depot, demande: '/reglages/demande.json', reponse: '/reglages/reponse.json' }
  const io: IoCopieALaDemande = {
    lireJson: (p) => fichiers.get(p),
    ecrireJson: (p, v) => fichiers.set(p, v),
    attendre: (ms) => {
      horloge += ms
      const demande = fichiers.get(conf.demande)
      if (demande && !fichiers.has(conf.reponse) && reponseDeLApp !== undefined)
        fichiers.set(
          conf.reponse,
          typeof reponseDeLApp === 'function' ? reponseDeLApp(demande) : reponseDeLApp
        )
    },
    maintenant: () => horloge,
    cible,
    path
  }
  return { conf, io, fichiers }
}

describe('copieAvantLEcriture — l’échange avec l’app', () => {
  const copie = path.join(depot, '.autowin-data/autowin-os/copies-de-taches/conv-1')

  it('une lecture ne demande rien : aucune copie', () => {
    const { conf, io, fichiers } = banc({ ok: true, chemin: copie })
    expect(copieAvantLEcriture(appel('Bash', { shell: 'git status' }), conf, io)).toBeUndefined()
    expect(fichiers.has(conf.demande)).toBe(false)
  })

  it('la première écriture demande la copie, attend, puis renvoie l’agent dans la copie', () => {
    const { conf, io, fichiers } = banc({ ok: true, chemin: copie })
    const motif = copieAvantLEcriture(
      appel('Edit', { chemin: path.join(depot, 'src/a.ts') }),
      conf,
      io
    )
    expect(fichiers.get(conf.demande)).toMatchObject({ chemin: path.join(depot, 'src/a.ts') })
    expect(motif).toContain('ouverte juste avant cette première modification')
    expect(motif).toContain(path.join(copie, 'src/a.ts'))
  })

  it('un fichier qu’un autre fil a pu écrire est nommé à l’agent, à l’ouverture comme au renvoi suivant', () => {
    const { conf, io } = banc({ ok: true, chemin: copie, sansAuteur: ['src/genere.ts'] })
    const ecriture = appel('Edit', { chemin: path.join(depot, 'src/a.ts') })
    const [ouverture, renvoi] = [1, 2].map(() => copieAvantLEcriture(ecriture, conf, io))
    expect(ouverture).toContain('ouverte juste avant cette première modification')
    expect(renvoi).toContain('Ce fil travaille dans sa copie')
    for (const motif of [ouverture, renvoi]) {
      expect(motif).toContain('par toi ou par un autre fil : src/genere.ts.')
      expect(motif).toContain('refais dans la copie ce que tu y as écrit toi-même')
    }
  })

  it('sans fichier douteux, le renvoi n’en dit rien', () => {
    const { conf, io } = banc({ ok: true, chemin: copie })
    expect(
      copieAvantLEcriture(appel('Edit', { chemin: path.join(depot, 'src/a.ts') }), conf, io)
    ).not.toContain('un autre fil')
  })

  it('copie déjà ouverte : une écriture dans le dossier partagé est renvoyée vers la copie, sans redemander', () => {
    const { conf, io, fichiers } = banc(undefined)
    fichiers.set(conf.reponse, { ok: true, chemin: copie })
    const motif = copieAvantLEcriture(appel('Bash', { shell: 'rm src/a.ts' }), conf, io)
    expect(motif).toContain(`cd "${copie}"`)
    expect(fichiers.has(conf.demande)).toBe(false)
    // L'écriture DANS la copie passe.
    expect(
      copieAvantLEcriture(appel('Edit', { chemin: path.join(copie, 'src/a.ts') }), conf, io)
    ).toBeUndefined()
  })

  it('ouverture refusée par l’app : le tour écrit dans le dossier partagé, comme avant', () => {
    const { conf, io } = banc({ ok: false, raison: 'pas un dépôt git' })
    expect(
      copieAvantLEcriture(appel('Write', { chemin: path.join(depot, 'a.md') }), conf, io)
    ).toBeUndefined()
  })

  it('l’app ne répond pas à temps : refus sans rien écrire, l’appel suivant relira la réponse', () => {
    const { conf, io } = banc(undefined)
    const motif = copieAvantLEcriture(
      appel('Write', { chemin: path.join(depot, 'a.md') }),
      { ...conf, attenteMs: 1_000 },
      io
    )
    expect(motif).toContain('pas encore prête')
  })
})

describe('module Codex, Grok et agy — le même contrôle, généré pour être chargé', () => {
  it('charge le module écrit sur le disque : un corps de code ne réclame rien, une vraie écriture si', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { pathToFileURL } = await import('node:url')
    const dir = mkdtempSync(path.join(tmpdir(), 'module-copie-'))
    const fichier = path.join(dir, 'copie-a-la-demande.mjs')
    writeFileSync(fichier, moduleCopieALaDemande(), 'utf8')
    const { motifDeCopie } = await import(pathToFileURL(fichier).href)
    // La copie est déjà ouverte : une écriture dans le code se fait renvoyer vers elle.
    const copie = path.join(dir, 'copie')
    const reponse = path.join(dir, 'reponse.json')
    writeFileSync(reponse, JSON.stringify({ ok: true, chemin: copie }), 'utf8')
    const conf = { depot, demande: path.join(dir, 'demande.json'), reponse, attenteMs: 1000 }
    const motif = (shell: string): string | undefined =>
      motifDeCopie([{ outil: 'Bash', chemin: '', shell, cwd: depot }], conf)
    expect(
      motif("node --input-type=module <<'EOF'\nconst f = (x) => x.endsWith('.ts')\nEOF")
    ).toBeUndefined()
    expect(motif('echo x > src/a.ts')).toContain(copie)
    // Les aides internes (variables, appels .NET) voyagent avec la fonction sérialisée.
    expect(motif("$f = 'src/a.ts'\n[IO.File]::WriteAllText($f, $c)")).toContain(copie)
    // Rejeu de conv-2041 sur le VRAI disque : le `cd` vers une copie disparue échoue, le checkout
    // qui suit le `;` vise le dossier partagé. Vers un dossier présent, il part ailleurs.
    const disparue = path.join(dir, 'copies-de-taches', 'conv-2041')
    expect(
      motif(`cd "${disparue}" && git status --short; git checkout --detach 3ed38f4`)
    ).toContain(copie)
    expect(
      motif(`cd "${dir}" && git status --short; git checkout --detach 3ed38f4`)
    ).toBeUndefined()
  })
})
