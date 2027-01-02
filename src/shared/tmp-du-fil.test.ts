import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { resoudreBash } from '../main/chat/relance-taches-de-fond'
import { jouerLeVraiCli, VERSION } from '../main/providers/vrai-cli.harness'
import { reglagesCliAutowin } from '../main/providers/claude'
import { refusReglageProd } from '../main/prod/prod-run-guard'
import { scriptHookGardes } from './garde-git-destructeur'
import { decouperHeredocs } from './heredocs'
import { commandeDansLeTmpDuFil } from './tmp-du-fil'

interface ReponseDuHook {
  updatedInput?: { command: string }
  additionalContext?: string
  permissionDecision?: string
}

const reecrire = (c: string): string =>
  commandeDansLeTmpDuFil(c, 'tmp-fil-A', decouperHeredocs, (nom) => nom === 'claude')

describe('commandeDansLeTmpDuFil', () => {
  it.each([
    [
      'cat > /tmp/p.py && python /tmp/p.py',
      'cat > /tmp/tmp-fil-A/p.py && python /tmp/tmp-fil-A/p.py'
    ],
    ['cd /tmp; ls /tmp/', 'cd /tmp/tmp-fil-A; ls /tmp/tmp-fil-A/'],
    ['x >"/tmp/a b.txt" 2>/tmp/e', 'x >"/tmp/tmp-fil-A/a b.txt" 2>/tmp/tmp-fil-A/e'],
    ['echo "$(cat /tmp/x)"', 'echo "$(cat /tmp/tmp-fil-A/x)"'],
    ['bash -c "a > /tmp/x"; cat /tmp/x', 'bash -c "a > /tmp/tmp-fil-A/x"; cat /tmp/tmp-fil-A/x'],
    ['node -e "lire(\'/tmp/x\')"', 'node -e "lire(\'/tmp/tmp-fil-A/x\')"'],
    ["# l'essai\ncat /tmp/x", "# l'essai\ncat /tmp/tmp-fil-A/x"],
    ['cp a /tmp/$N.txt', 'cp a /tmp/tmp-fil-A/$N.txt'],
    [
      "cat > /tmp/r.sh <<'E'\necho > /tmp/o\nE\nbash /tmp/r.sh; cat /tmp/o",
      "cat > /tmp/tmp-fil-A/r.sh <<'E'\necho > /tmp/tmp-fil-A/o\nE\nbash /tmp/tmp-fil-A/r.sh; cat /tmp/tmp-fil-A/o"
    ]
  ])('déplace le chemin : %s', (avant, apres) => {
    expect(reecrire(avant)).toBe(apres)
    // Un chemin déjà déplacé (recopié d'une sortie) n'est pas déplacé deux fois.
    expect(reecrire(apres)).toBe(apres)
  })

  it.each([
    'git commit -m "sorties dans /tmp/x"',
    'git grep -n "/tmp/x" -- src',
    "cat > src/a.test.ts <<'E'\nconst f = '/tmp/x'\nE",
    'cat C:/tmp/x; cat .autowin/tmp/x; curl http://h/tmp/x',
    'tail /tmp/claude/tasks/b.output',
    'echo /tmpx'
  ])('ne touche pas : %s', (commande) => {
    expect(reecrire(commande)).toBe(commande)
  })
})

describe('deux fils en même temps', () => {
  // Préfixe d'un dossier de réglages vivant : le nettoyeur de fin de suite l'épargne.
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-os-settings-'))
  const garde = join(dossier, 'garde.mjs')
  writeFileSync(garde, scriptHookGardes(refusReglageProd), 'utf8')
  const partage = process.platform === 'win32' ? tmpdir() : '/tmp'
  const fils = ['essai-a', 'essai-b'].map((f) => `${f}-${process.pid}`)
  const nom = `ed-${process.pid}.py`
  afterAll(() => {
    rmSync(dossier, { recursive: true, force: true })
    for (const f of fils) {
      rmSync(join(partage, `tmp-fil-${f}`), { recursive: true, force: true })
      if (process.platform === 'win32' && existsSync('/tmp'))
        rmSync(`/tmp/tmp-fil-${f}`, { recursive: true, force: true })
    }
    rmSync(join(partage, nom), { force: true })
  })

  const env = (fil?: string): NodeJS.ProcessEnv => {
    const e = { ...process.env }
    delete e.AUTOWIN_CONVERSATION_ID
    delete e.AUTOWIN_FIL_DU_CHAT
    return fil ? { ...e, AUTOWIN_FIL_DU_CHAT: fil } : e
  }
  const reponse = (command: string, fil?: string): ReponseDuHook | undefined => {
    const r = spawnSync(process.execPath, [garde], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dossier }),
      encoding: 'utf8',
      env: env(fil)
    })
    expect(r.stderr).toBe('')
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : undefined
  }
  const jouer = (command: string, fil?: string): string =>
    spawnSync(resoudreBash(), ['-c', reponse(command, fil)?.updatedInput?.command ?? command], {
      encoding: 'utf8'
    }).stdout.trim()

  it('chacun relit SON fichier, alors que sans fil le second écrase le premier', () => {
    jouer(`echo premier > /tmp/${nom}`)
    jouer(`echo second > /tmp/${nom}`)
    expect(jouer(`cat /tmp/${nom}`)).toBe('second')

    jouer(`echo A > /tmp/${nom}`, fils[0])
    jouer(`echo B > /tmp/${nom}`, fils[1])
    expect(jouer(`cat /tmp/${nom}`, fils[0])).toBe('A')
    expect(jouer(`cat /tmp/${nom}`, fils[1])).toBe('B')
  })

  it('prévient l’agent une seule fois, et un refus reste un refus', () => {
    rmSync(join(partage, `tmp-fil-${fils[0]}`), { recursive: true, force: true })
    expect(reponse('ls /tmp/a', fils[0])?.additionalContext).toContain(`/tmp/tmp-fil-${fils[0]}/x`)
    expect(reponse('ls /tmp/a', fils[0])?.additionalContext).toBeUndefined()
    expect(reponse('cat /tmp/a; git reset --hard', fils[0])?.permissionDecision).toBe('deny')
  })

  it('une commande longue part en fond ET dans le dossier du fil', () => {
    const r = spawnSync(process.execPath, [garde], {
      input: JSON.stringify({
        tool_name: 'Bash',
        tool_input: { command: 'x > /tmp/s', timeout: 900_000 },
        cwd: dossier
      }),
      encoding: 'utf8',
      env: env(fils[0])
    })
    expect(JSON.parse(r.stdout).hookSpecificOutput.updatedInput).toMatchObject({
      command: `x > /tmp/tmp-fil-${fils[0]}/s`,
      run_in_background: true
    })
  })

  it.skipIf(!VERSION)(
    'le vrai CLI exécute la commande dans le dossier de chaque fil',
    async () => {
      for (const fil of fils) {
        const dir = join(dossier, `cli-${fil}`)
        mkdirSync(dir)
        const settings = join(dir, 'settings.json')
        writeFileSync(settings, JSON.stringify(reglagesCliAutowin(garde)), 'utf8')
        await jouerLeVraiCli({
          dir,
          settings,
          cwd: dir,
          outils: 'Bash',
          gitBash: true,
          envEnPlus: { AUTOWIN_CONVERSATION_ID: fil },
          appels: () => [
            { name: 'Bash', input: { command: `echo ${fil} > /tmp/${nom}`, description: 'x' } }
          ]
        })
      }
      for (const fil of fils) expect(jouer(`cat /tmp/${nom}`, fil)).toBe(fil)
    },
    120_000
  )
})
