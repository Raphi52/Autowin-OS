import { describe, expect, it, vi } from 'vitest'
import { refusCommandeLongueAuPremierPlan } from './garde-commande-longue'
import { FAMILLES_GROW, gesteDeTravail, nomDuFichierGrow } from './garde-grow-avant-travail'
import { refusArretHote, refusBoucle } from './garde-hote-et-boucle'
import { refusEcritureModAutowin } from './garde-mod-autowin'
import { refusRechercheRecursive } from './garde-recherche-recursive'
import { refusTacheWindows } from './garde-tache-windows'

/** Chaque garde, refus et jumeau permis : une garde muette laisse passer, une garde nerveuse bloque le travail. */
describe('la recherche dans tout le dépôt', () => {
  const racine = 'D:/depot'
  const lire = (commande: string): string | undefined =>
    refusRechercheRecursive(commande, racine, (dossier) => dossier === racine)

  it.each([
    'grep -r motif',
    'grep -r motif .',
    'grep -rn motif ./',
    'grep -R motif *',
    'grep --recursive motif .',
    'grep --dereference-recursive motif .',
    'grep -r "a b" src .',
    'grep -r -e motif .',
    'grep -re motif .',
    'grep -r -f motifs.txt .',
    'grep -r --regexp=motif .',
    'grep -r --include=*.ts -A 3 motif .',
    'grep -r -m 1 motif .',
    'grep -r motif . > sortie.txt',
    'grep -r motif . 2> erreurs',
    'grep -r motif . 2>/dev/null',
    'echo a; grep -r motif',
    'echo a | grep -r motif .',
    'cd D:/depot && grep -r motif .',
    'cd "D:/depot" && grep -r motif .',
    '/usr/bin/grep -r motif .',
    'grep -r motif \\\n .',
    'grep -r motif .autowin-data',
    'grep -r motif .autowin-data/autowin-os/',
    'grep -r motif D:\\\\ailleurs\\\\.autowin-tmp',
    'grep -r motif src .autowin-tmp/'
  ])('refusée : %s', (commande) => {
    expect(lire(commande)).toMatch(/^Recherche récursive refusée/)
  })

  it.each([
    '',
    'grep motif .',
    'grep -n motif src/a.ts',
    'grep -r motif src scripts',
    'grep -rE motif src',
    // -E et -F sont des drapeaux : le mot suivant reste le motif, pas un dossier.
    'grep -r -E . src',
    'grep -r -F . src',
    'grep -r -e . src',
    'grep -r -f . src',
    'grep -r -A 3 . src',
    'grep -r motif src > .',
    'grep -r motif .autowin-data/autowin-os/murs-rencontres.json',
    'git grep -r motif .',
    'git status && git grep motif',
    'find . | xargs grep -r motif',
    'xargs grep -r motif',
    'cd src && grep -r motif .',
    'cd /ailleurs && grep -r motif .',
    'cd ~ && grep -r motif .',
    'echo "a; grep -r motif ."',
    'ls -r .'
  ])('permise : %s', (commande) => {
    expect(lire(commande)).toBeUndefined()
  })

  it('un changement de dossier se suit pas à pas, et une commande absente ne casse rien', () => {
    const vus: string[] = []
    const noter = (dossier: string): boolean => vus.push(dossier) < 0
    refusRechercheRecursive('cd src && grep -r a . ; cd /d/x && grep -r a', racine, noter)
    expect(vus).toEqual(['D:/depot/src', 'd:/x'])
    expect(refusRechercheRecursive(undefined as never, racine, () => true)).toBeUndefined()
  })
})

describe('l’arrêt de l’app elle-même', () => {
  it.each([
    'taskkill /F /IM electron.exe',
    'taskkill /im "node.exe" /f',
    'Stop-Process -Name node',
    'spps -n electron',
    'kill -name autowin',
    'Get-Process node | Stop-Process',
    'gps -Name electron | kill',
    'pkill node',
    'pkill -9 -f electron',
    'killall node',
    'wmic process where name="node.exe" delete',
    'wmic process where "name=\'electron.exe\'" call terminate'
  ])('refusé : %s', (commande) => {
    expect(refusArretHote(commande)).toMatch(/^Arrêt de l'app hôte refusé/)
  })

  it.each([
    '',
    '  ',
    'taskkill /PID 1234 /F',
    'taskkill /IM notepad.exe',
    'Stop-Process -Id 1234',
    'Get-Process node',
    'pkill python',
    'wmic process where name="node.exe" get processid',
    'node script.js'
  ])('permis : %s', (commande) => {
    expect(refusArretHote(commande)).toBeUndefined()
  })

  it('une commande absente ne casse rien', () => {
    expect(refusArretHote(undefined as never)).toBeUndefined()
  })
})

describe('le même appel refait à l’identique', () => {
  it('se refuse à la troisième fois d’affilée, et dit laquelle', () => {
    expect(refusBoucle([], 'a')).toBeUndefined()
    expect(refusBoucle(['a'], 'a')).toBeUndefined()
    expect(refusBoucle(['a', 'a'], 'a')).toContain('la 3e fois')
    expect(refusBoucle(['a', 'a', 'a'], 'a')).toContain('la 4e fois')
    expect(refusBoucle(['a', 'a', 'b'], 'a')).toBeUndefined()
    expect(refusBoucle(['a', 'b', 'a'], 'a')).toBeUndefined()
    expect(refusBoucle(['', '', ''], '')).toBeUndefined()
    expect(refusBoucle(['a'], 'a', 2)).toContain('la 2e fois')
  })
})

describe('une tâche posée dans le Planificateur Windows', () => {
  it.each([
    'schtasks /create /tn x',
    'schtasks.exe -change /tn x',
    'Register-ScheduledTask -TaskName x',
    'Set-ScheduledTask x',
    '$dossier.RegisterTaskDefinition("x")',
    '$dossier.RegisterTask ("x")'
  ])('refusée : %s', (commande) => {
    expect(refusTacheWindows(commande)).toMatch(/^Création de tâche Windows refusée/)
  })
  it.each(['', ' ', 'schtasks /query', 'Get-ScheduledTask', 'schtasks /query; echo /create'])(
    'permise : %s',
    (commande) => {
      expect(refusTacheWindows(commande)).toBeUndefined()
    }
  )
  it('une commande absente ne casse rien', () => {
    expect(refusTacheWindows(undefined as never)).toBeUndefined()
  })
})

describe('une commande longue au premier plan', () => {
  const lire = (entree: unknown, outil = 'Bash'): string | undefined =>
    refusCommandeLongueAuPremierPlan(outil, entree)

  it('se refuse au-delà de dix minutes, pour les deux terminaux', () => {
    const refus = /^Commande longue au premier plan refusée/
    expect(lire({ command: 'x', timeout: 600_001 })).toMatch(refus)
    expect(lire({ command: 'x', timeout: '600001' }, 'PowerShell')).toMatch(refus)
    expect(lire({ timeout: 600_001, run_in_background: 'oui' })).toMatch(refus)
  })

  it('reste permise à dix minutes pile, en fond, sans délai, pour l’attente, ou un autre outil', () => {
    expect(lire({ command: 'x', timeout: 600_000 })).toBeUndefined()
    expect(lire({ command: 'x', timeout: 900_000, run_in_background: true })).toBeUndefined()
    expect(lire({ command: 'x' })).toBeUndefined()
    expect(lire(undefined)).toBeUndefined()
    expect(lire({ command: 'x/Attendre-Fin.ps1 f', timeout: 900_000 })).toBeUndefined()
    expect(lire({ command: 'x', timeout: 900_000 }, 'Read')).toBeUndefined()
  })
})

describe('écrire dans le mod partagé par tous les runs', () => {
  const PROTEGE = 'D:\\Depot\\mods\\autowin'
  const ecrit = (
    e: Partial<Parameters<typeof refusEcritureModAutowin>[0]>,
    protege: string | undefined = PROTEGE
  ): string | undefined =>
    refusEcritureModAutowin(
      { outil: 'Write', chemin: '', shell: '', cwd: 'D:/copie', estUnRun: true, ...e },
      protege
    )

  it.each([
    'D:\\Depot\\mods\\autowin',
    'd:/depot/mods/autowin/a.json',
    '/d/Depot/mods/autowin/a.json',
    'D:/Depot/src/../mods/./autowin/a.json',
    '../Depot/mods/autowin/a.json'
  ])('fichier refusé : %s', (chemin) => {
    for (const outil of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
      expect(ecrit({ outil, chemin })).toContain(`écriture refusée : ${chemin}`)
  })

  it.each(['', 'mods/autowin/a.json', 'D:/Depot/mods/autowin-bis/a.json', 'D:/Depot/mods', '/a/b'])(
    'fichier permis : %s',
    (chemin) => {
      expect(ecrit({ chemin })).toBeUndefined()
    }
  )

  it.each([
    'echo x > D:/Depot/mods/autowin/a.json',
    'echo x >> "D:\\Depot\\mods\\autowin\\a.json"',
    'rm -rf /d/Depot/mods/autowin',
    'cp a.json D:/Depot/mods/autowin/',
    'sed -i s/a/b/ D:/Depot/mods/autowin/a.json',
    'perl -pi -e s/a/b/ D:/Depot/mods/autowin/a.json',
    'node -e "fs.writeFileSync(\'D:/Depot/mods/autowin/a.json\')"',
    'Set-Content D:/Depot/mods/autowin/a.json x'
  ])('commande refusée : %s', (shell) => {
    expect(ecrit({ outil: 'Bash', shell })).toMatch(/^écriture refusée/)
  })

  it.each([
    '',
    'cat D:/Depot/mods/autowin/a.json',
    'sed s/a/b/ D:/Depot/mods/autowin/a.json',
    'rm -rf D:/Depot/mods/autowin-bis',
    'rm a.json'
  ])('commande permise : %s', (shell) => {
    expect(ecrit({ outil: 'Bash', shell })).toBeUndefined()
  })

  it('hors d’un run, ou sans dossier protégé, la garde se tait', () => {
    const chemin = 'D:/Depot/mods/autowin/a.json'
    expect(ecrit({ chemin, estUnRun: false })).toBeUndefined()
    expect(refusEcritureModAutowin({ chemin } as never, undefined)).toBeUndefined()
    expect(refusEcritureModAutowin(undefined as never, PROTEGE)).toBeUndefined()
    expect(ecrit({ outil: undefined, shell: undefined })).toBeUndefined()
  })
})

describe('ce qui compte comme une modification', () => {
  const geste = (outil: string, entree: object = {}, code = false): boolean =>
    gesteDeTravail(outil, entree, () => code)

  it('les outils d’édition, et une commande seulement si elle écrit dans le code', () => {
    for (const outil of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'mcp__x__edit_file'])
      expect(geste(outil), outil).toBe(true)
    for (const outil of ['create_file', 'move_file', 'mcp__x__delete_file'])
      expect(geste(outil), outil).toBe(true)
    for (const outil of ['Bash', 'PowerShell', 'Monitor']) {
      expect(geste(outil, {}, true), outil).toBe(true)
      expect(geste(outil, {}, false), outil).toBe(false)
    }
    const jamais = vi.fn(() => true)
    expect(gesteDeTravail('Read', {}, jamais)).toBe(false)
    expect(gesteDeTravail(undefined as never, {}, jamais)).toBe(false)
    expect(jamais).not.toHaveBeenCalled()
  })

  it('un plan seulement quand il se dépose', () => {
    const plan = 'mcp__autowin__plan_de_lots'
    expect(geste(plan, { action: 'deposer' })).toBe(true)
    expect(geste(plan, { plan: {} })).toBe(true)
    expect(geste(plan, {})).toBe(false)
    expect(geste(plan, { action: 'etat', plan: {} })).toBe(false)
  })

  it('un nom de fil ne sort pas de son dossier, et chaque famille a son nom propre', () => {
    expect(nomDuFichierGrow('conv-12')).toBe('conv-12.json')
    expect(nomDuFichierGrow('../a b')).toBe('___a_b.json')
    expect(new Set(FAMILLES_GROW.map((f) => f.id)).size).toBe(FAMILLES_GROW.length)
  })
})
