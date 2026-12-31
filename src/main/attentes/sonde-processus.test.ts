import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { resoudreBash } from '../chat/relance-taches-de-fond'
import { runtimeDuRelais } from '../runs/survivable-spawn'
import { lireReglagesAttentes } from './reglages-attentes'
import {
  creerSonde,
  lirePhoto,
  mesurerArbre,
  reconnaitreAttente,
  sonderSiMuette,
  trouverLeShell,
  type Photo
} from './sonde-processus'
import type { Programmes } from './programme-interprete'
import {
  jugerAttente,
  noterAvancement,
  noterMesure,
  nouvelleAttente,
  type Attente,
  type VerdictAttente
} from './verdict-attente'

const R = lireReglagesAttentes({})
const T0 = 1_800_000_000_000
const S = 1000
const enFiletime = (ms: number): number => (ms + 11_644_473_600_000) * 10_000

type Ligne = [pid: number, parent: number, nom: string, creeA?: number]

const photo = (lignes: Ligne[], connexions: number[] = [], msys: string[] = []): Photo =>
  lirePhoto(
    JSON.stringify({
      processus: lignes.map(([pid, parent, nom, creeA = T0]) => [
        pid,
        parent,
        nom,
        nom,
        enFiletime(creeA),
        0,
        0,
        0,
        0
      ]),
      connexions,
      msys
    })
  )

const commande = (pid = 10): Attente =>
  nouvelleAttente({ id: 'a', qui: 'commande', nom: 'x', pid }, T0)
const pids = (p: Photo, a: Attente = commande()): number[] | undefined =>
  mesurerArbre(p, a, T0)
    ?.processus.map((x) => x.pid)
    .sort((x, y) => x - y)

describe('découpe de l’arbre', () => {
  it('garde les descendants et leurs connexions, pas les voisins', () => {
    const p = photo(
      [
        [10, 1, 'cmd.exe'],
        [11, 10, 'node.exe'],
        [12, 11, 'git.exe'],
        [20, 1, 'chrome.exe']
      ],
      [12, 20, 20]
    )
    expect(pids(p)).toEqual([10, 11, 12])
    expect(mesurerArbre(p, commande(), T0)?.connexions).toBe(1)
  })

  it('un parent plus jeune que son enfant est un numéro réattribué', () => {
    const p = photo([
      [10, 1, 'cmd.exe'],
      [11, 10, 'vieux.exe', T0 - S]
    ])
    expect(pids(p)).toEqual([10])
  })

  it('suit le vrai parent donné par Git Bash quand celui de Windows est mort', () => {
    const lignes: Ligne[] = [
      [10, 1, 'bash.exe'],
      [12, 999, 'node.exe']
    ]
    const table = [
      '      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND',
      '     1936       1    1936         10  ?         197609 09:12:01 /usr/bin/bash',
      'S    1940    1936    1936         12  ?         197609 09:12:02 /c/node'
    ].join('\n')
    expect(pids(photo(lignes))).toEqual([10])
    expect(pids(photo(lignes, [], [table]))).toEqual([10, 12])
  })

  it('un descendant déjà vu reste suivi après la mort de ses parents', () => {
    const avant = photo([
      [10, 1, 'cmd.exe'],
      [11, 10, 'node.exe']
    ])
    const suivie = noterMesure(commande(), mesurerArbre(avant, commande(), T0 + S)!, R)
    expect(pids(photo([[11, 10, 'node.exe']]), suivie)).toEqual([11])
    expect(pids(photo([[11, 1, 'autre.exe', T0 + 9 * S]]), suivie)).toEqual([])
  })

  it('la console rattache un programme dont le lanceur est déjà mort', () => {
    const lignes: Ligne[] = [
      [10, 1, 'cmd.exe'],
      [11, 10, 'conhost.exe'],
      [12, 999, 'node.exe'],
      [13, 999, 'voisin.exe']
    ]
    const p = photo(lignes)
    expect(pids(p)).toEqual([10, 11])
    p.consoles = new Map([
      [10, 11],
      [12, 11],
      [13, 14]
    ])
    expect(pids(p)).toEqual([10, 11, 12])
  })

  it('ne reste qu’un shell, ou un script illisible : aveugle ; un vrai programme : non', () => {
    const seul = photo([[10, 1, 'bash.exe']])
    expect(mesurerArbre(seul, commande(), T0)).toHaveProperty('aveugle')
    const lisible = photo([
      [10, 1, 'bash.exe'],
      [11, 10, 'node.exe']
    ])
    expect(mesurerArbre(lisible, commande(), T0)).not.toHaveProperty('aveugle')
    const illisible = new Map([[11, { illisible: true }]])
    expect(mesurerArbre(lisible, commande(), T0, illisible)).toHaveProperty('aveugle')
  })

  it('un programme inconnu dort peut-être ; git, immobile, est bloqué', () => {
    const avec = (nom: string): unknown => {
      const lignes: Ligne[] = [
        [10, 1, 'bash.exe'],
        [11, 10, nom]
      ]
      return mesurerArbre(photo(lignes), commande(), T0)
    }
    for (const nom of [
      'git-lfs.exe',
      'git-remote-https.exe',
      'ping.exe',
      'gh.exe',
      'ruby.exe',
      'jeu.exe'
    ])
      expect(avec(nom), nom).toHaveProperty('aveugle')
    expect(avec('git.exe')).not.toHaveProperty('aveugle')
  })

  it('un partage réseau, un guet, npm sans enfant : inconnu', () => {
    const avec = (nom: string, ligne: string, programmes?: Programmes): unknown => {
      const p = photo([
        [10, 1, 'bash.exe'],
        [11, 10, nom]
      ])
      p.processus.get(11)!.commande = ligne
      return mesurerArbre(p, commande(), T0, programmes)
    }
    expect(avec('find.exe', 'find //serveur/partage -name x')).toHaveProperty('aveugle')
    expect(avec('esbuild.exe', 'esbuild a.ts --watch')).toHaveProperty('aveugle')
    expect(avec('find.exe', 'find C:/x -name x')).not.toHaveProperty('aveugle')
    expect(avec('cp.exe', '"C:\\x\\cp.exe" a C:\\\\b\\\\c')).not.toHaveProperty('aveugle')
    const npm = new Map([[11, { lanceur: true }]])
    expect(avec('node.exe', 'npm install', npm)).toHaveProperty('aveugle')
  })

  it('numéro réattribué avant la première photo : pas de mesure, donc inconnu', async () => {
    const p = photo([[10, 1, 'innocent.exe', T0 + 30 * S]])
    expect(mesurerArbre(p, commande(), T0 + 60 * S)).toBeNull()
    const sonder = creerSonde(async () => p)
    expect(await sonder(commande(), () => T0 + 60 * S, R)).toHaveProperty('echec')
  })
})

describe('attentes reconnues', () => {
  const encodee = Buffer.from('Start-Sleep -Seconds 90', 'utf16le').toString('base64')
  it.each([
    ['sleep.exe', 'sleep 300', null],
    ['timeout.exe', 'C:\\Windows\\system32\\timeout.exe /t 30 /nobreak', null],
    ['docker.exe', 'docker build .', null],
    ['powershell.exe', 'powershell -Command Start-Sleep 300', 300_000],
    ['powershell.exe', 'powershell -c "Start-Sleep -Milliseconds 500; Start-Sleep -s 2"', 2500],
    ['powershell.exe', 'powershell -c "while(1){Start-Sleep 5}"', null],
    ['powershell.exe', 'powershell -c "Start-Sleep $n"', null],
    ['powershell.exe', `powershell -EncodedCommand ${encodee}`, 90_000],
    ['powershell.exe', 'powershell -File C:\\d\\scripts\\attendre-fin.ps1', null],
    ['python.exe', 'python -c "import time; time.sleep(60)"', 60_000]
  ])('%s : %s', (nom, ligne, dureeMs) => {
    expect(reconnaitreAttente({ nom, commande: ligne })).toMatchObject({ dureeMs })
  })

  it.each([
    ['node.exe', 'node vitest'],
    ['timeout.exe', '"C:\\Program Files\\Git\\usr\\bin\\timeout.exe" 120 npx vitest'],
    ['bash.exe', 'bash -c "sleep 2; node x"'],
    ['powershell.exe', 'powershell -Command Get-Date']
  ])('rien à reconnaître dans %s : %s', (nom, ligne) => {
    expect(reconnaitreAttente({ nom, commande: ligne })).toBeNull()
  })
})

describe('sonde partagée', () => {
  const p = photo([
    [10, 1, 'a.exe'],
    [20, 1, 'b.exe']
  ])
  const a60 = (): number => T0 + 60 * S

  it('dix attentes muettes ensemble ne prennent qu’une photo', async () => {
    const prendre = vi.fn(async () => p)
    const sonder = creerSonde(prendre)
    const mesures = await Promise.all(
      Array.from({ length: 10 }, (_, i) => sonder(commande(i % 2 ? 10 : 20), a60, R))
    )
    expect(prendre).toHaveBeenCalledTimes(1)
    expect(mesures.every((m) => m && 'processus' in m && m.processus.length === 1)).toBe(true)
  })

  it('avant 60 s de silence, aucune photo', async () => {
    const prendre = vi.fn(async () => p)
    expect(await creerSonde(prendre)(commande(), () => T0 + 59 * S, R)).toBeUndefined()
    expect(prendre).not.toHaveBeenCalled()
  })

  it('photo refusée, illisible ou sans fin : échec dit, jamais une exception', async () => {
    const refusee = creerSonde(() => Promise.reject(new Error('accès refusé')))
    expect(await refusee(commande(), a60, R)).toEqual({ a: a60(), echec: 'accès refusé' })
    expect(() => lirePhoto('')).toThrow()
    expect(() =>
      lirePhoto('{"processus":[[1,0,"x","",0,null,0,0,0]],"connexions":[],"msys":[]}')
    ).toThrow('mesure illisible')

    const prendre = vi.fn(() => new Promise<Photo>(() => undefined))
    const sansFin = creerSonde(prendre)
    const court = { ...R, delaiSondeMs: 20 }
    expect(await sansFin(commande(), a60, court)).toMatchObject({ echec: 'délai dépassé' })
    await sansFin(commande(), a60, court)
    expect(prendre).toHaveBeenCalledTimes(1)
  })
})

/** Vraiment bloqué : il lit une entrée ouverte où personne n'écrira. */
const BLOQUE = 'process.stdin.resume()'
/** Celui-ci attend un autre programme, par un tuyau : rien ne prouve qu'il soit bloqué. */
const TUYAU =
  's=String.fromCharCode(92);require("net").createServer().listen(s+s+"."+s+"pipe"+s+"sonde-"+process.pid)'

const GIT_BASH = resoudreBash()

/**
 * Un vrai `node.exe`. Quand l'app joue la suite, `process.execPath` est `electron.exe` : la sonde ne sait pas
 * lire le programme d'une application et répond « inconnu », jamais « figé ». C'est voulu ; ce n'est pas ce
 * que ces cas vérifient.
 */
const NODE = runtimeDuRelais()

describe.runIf(process.platform === 'win32')('vrais processus', () => {
  const aArreter = new Set<number>()
  afterAll(() => {
    for (const pid of aArreter) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Déjà sorti.
      }
    }
  })

  /** Processus et mesures réels ; seule l'horloge avance plus vite que le temps. */
  async function jugerLesVrais(
    lancements: Record<string, [string, string[]]>
  ): Promise<Record<string, VerdictAttente>> {
    const base = Date.now()
    let avance = 0
    const horloge = (): number => Date.now() + avance
    let suivis = Object.entries(lancements).map(([id, [programme, args]]) => {
      const enfant = spawn(programme, args, {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true // une console par commande, comme les CLI
      })
      aArreter.add(enfant.pid!)
      return nouvelleAttente({ id, qui: 'commande', nom: id, pid: enfant.pid }, Date.now())
    })
    // Le démarrage consomme, et la photo du test précédent ignore encore ces processus.
    await new Promise((fini) => setTimeout(fini, 5500))
    let verdicts: VerdictAttente[] = []
    for (const secondes of [65, 95, 130]) {
      avance = Math.max(avance, base + secondes * S - Date.now())
      suivis = await Promise.all(
        suivis.map(async (suivi) => {
          const mesure = await sonderSiMuette(suivi, horloge, R)
          if (!mesure) return suivi
          expect(mesure).not.toHaveProperty('echec')
          if ('processus' in mesure) mesure.processus.forEach((x) => aArreter.add(x.pid))
          return noterMesure(suivi, mesure, R)
        })
      )
      verdicts = suivis.map((suivi) => jugerAttente(suivi, horloge(), R))
      suivis = verdicts.map((v) => v.attente)
      // Au-delà de la durée de vie d'une photo partagée.
      if (secondes < 130) await new Promise((fini) => setTimeout(fini, 5500))
    }
    return Object.fromEntries(verdicts.map((v) => [v.attente.id, v]))
  }

  it('figé, calcul muet et sleep : seul le premier est figé', { timeout: 120_000 }, async () => {
    const verdicts = await jugerLesVrais({
      fige: [NODE, ['-e', BLOQUE]],
      tuyau: [NODE, ['-e', TUYAU]],
      pause: [NODE, ['-e', 'setTimeout(() => {}, Number(12e4))']],
      calcul: [NODE, ['-e', 'for (const t = Date.now(); Date.now() - t < 12e4; );']],
      sleep: ['powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 120']]
    })
    expect(verdicts.fige).toMatchObject({
      etat: 'fige',
      motif: 'ni sortie, ni processeur, ni disque'
    })
    expect(verdicts.tuyau.etat).toBe('inconnu')
    expect(verdicts.pause.etat).toBe('inconnu')
    expect(verdicts.calcul.etat).toBe('avance')
    expect(verdicts.calcul.attente.dernierAvancement.nature).toBe('processeur')
    expect(verdicts.sleep).toMatchObject({
      etat: 'attente-legitime',
      motif: 'pause volontaire (sleep)'
    })
    // Le flux parle à nouveau : le verdict tombe aussitôt.
    const { attente } = verdicts.fige
    expect(jugerAttente(noterAvancement(attente, attente.vuA), attente.vuA, R).etat).toBe('avance')
  })

  it.runIf(existsSync(GIT_BASH))(
    'mêmes verdicts sous Git Bash, qui détache ses enfants de leur parent Windows',
    { timeout: 120_000 },
    async () => {
      const node = NODE.replaceAll('\\', '/')
      const verdicts = await jugerLesVrais({
        fige: [GIT_BASH, ['-c', `env "${node}" -e '${BLOQUE}' | cat; echo`]],
        perl: [GIT_BASH, ['-c', 'perl -e "sleep 120"; echo']],
        calcul: [
          GIT_BASH,
          [
            '-c',
            `env "${node}" -e 'for (const t = Date.now(); Date.now() - t < 12e4; );' | cat; echo`
          ]
        ],
        sleep: [GIT_BASH, ['-c', 'env sleep 120 | cat; echo']],
        // Le shell a fini son travail ; un enfant oublié garde sa sortie ouverte.
        sortieTenue: [GIT_BASH, ['-c', `("${node}" -e '${BLOQUE}' <&0 &) | cat; echo`]]
      })
      expect(verdicts.sortieTenue.etat).toBe('fige')
      expect(verdicts.fige.etat).toBe('fige')
      expect(verdicts.calcul.etat).toBe('avance')
      expect(verdicts.sleep.etat).toBe('attente-legitime')
      expect(verdicts.perl.etat).toBe('attente-legitime')
    }
  )
})

describe('trouver le shell d’une commande', () => {
  const trouver = (
    p: Photo,
    pidCli: number,
    texte: string,
    seule: boolean,
    fonds = 0,
    depuis = T0
  ): number | null => trouverLeShell(p, pidCli, { commande: texte, seule, fonds, depuis })

  const avecCommandes = (
    ...shells: Array<[pid: number, parent: number, commande: string]>
  ): Photo =>
    lirePhoto(
      JSON.stringify({
        processus: [
          [1, 0, 'claude.exe', 'claude', enFiletime(T0), 0, 0, 0, 0],
          ...shells.map(([pid, parent, texte]) => [
            pid,
            parent,
            'bash.exe',
            texte,
            enFiletime(T0),
            0,
            0,
            0,
            0
          ])
        ],
        connexions: [],
        msys: []
      })
    )

  it('par le texte, quels que soient les guillemets', () => {
    const p = avecCommandes([10, 1, 'bash -c "npm run \\"build\\""'], [11, 1, 'bash -c autre'])
    expect(trouver(p, 1, "npm run 'build'", false)).toBe(10)
  })

  it('le seul shell ouvert, quand la commande n’y est pas écrite', () => {
    const p = avecCommandes([10, 1, 'bash -c eval'], [11, 10, 'bash -c eval'])
    expect(trouver(p, 1, 'npm run build', true)).toBe(10)
  })

  it('le shell qui a lancé un programme, pas celui que Claude garde d’avance', () => {
    const arbre = (...programmes: Ligne[]): Photo =>
      photo([
        [1, 0, 'claude.exe'],
        [10, 1, 'bash.exe'],
        [11, 10, 'bash.exe'],
        [20, 1, 'bash.exe'],
        [21, 20, 'bash.exe'],
        ...programmes
      ])
    expect(trouver(arbre([12, 11, 'node.exe']), 1, 'npm run build', true)).toBe(10)
    expect(trouver(arbre(), 1, 'npm run build', true)).toBeNull()
    const deux = arbre([12, 11, 'node.exe'], [22, 21, 'node.exe'])
    expect(trouver(deux, 1, 'npm run build', true)).toBeNull()
    // Une commande plus ancienne est ouverte : le shell occupé est le sien.
    expect(trouver(arbre([12, 11, 'node.exe']), 1, 'npm run build', false)).toBeNull()
  })

  describe('pendant qu’une tâche de fond tourne', () => {
    /** 10 : le shell de fond, lancé à T0. 20 : la commande, demandée à T0 + 60 s. */
    const arbre = (fond: Ligne[], devant: Ligne[]): Photo =>
      photo([[1, 0, 'claude.exe'], [10, 1, 'bash.exe'], [20, 1, 'bash.exe'], ...fond, ...devant])
    const A60 = T0 + 60 * S
    const chercher = (p: Photo, texte = 'npm run build', depuis = A60): number | null =>
      trouver(p, 1, texte, true, 1, depuis)

    it('c’est le shell dont les programmes sont nés après la demande', () => {
      const p = arbre([[11, 10, 'node.exe', T0]], [[21, 20, 'node.exe', A60]])
      expect(chercher(p)).toBe(20)
    })
    it('le seul shell occupé est celui du fond, même s’il vient de relancer un programme', () => {
      expect(chercher(arbre([[11, 10, 'node.exe', T0]], []))).toBeNull()
      expect(chercher(arbre([[11, 10, 'node.exe', A60]], []))).toBeNull()
    })
    it('deux candidats : le texte de leurs programmes départage, sinon aucun', () => {
      const p = arbre([[11, 10, 'node.exe', A60]], [[21, 20, 'powershell.exe', A60]])
      expect(chercher(p)).toBeNull()
      p.processus.get(21)!.commande = '"C:\\x\\powershell.exe" -Command "Get-Date -Format o"'
      const texte = 'date; powershell -Command "Get-Date -Format o"; echo'
      expect(chercher(p, texte)).toBe(20)
      // Le même programme lancé des deux côtés : le doute revient.
      p.processus.get(11)!.commande = p.processus.get(21)!.commande
      expect(chercher(p, texte)).toBeNull()
    })
  })

  it('jamais le relais de l’app, dont l’arbre contient le CLI lui-même', () => {
    // Suivi à la place du shell, il ferait passer l'activité du CLI pour celle de la commande.
    const relais = 'powershell -File C:\\x\\windows-survivable-runner-v13.ps1 -ProgrammeB64 eA=='
    const p = avecCommandes([5, 1, relais], [10, 5, 'bash -c eval'])
    expect(trouver(p, 1, 'npm run build', true)).toBe(10)
    expect(trouver(avecCommandes([5, 1, relais]), 1, 'npm run build', true)).toBeNull()
  })

  it('aucun, dès qu’un doute existe', () => {
    const deux = avecCommandes([10, 1, 'bash -c eval'], [11, 1, 'bash -c eval'])
    expect(trouver(deux, 1, 'npm run build', true)).toBeNull()
    // Une autre commande est en cours : ce shell est peut-être le sien.
    const un = avecCommandes([10, 1, 'bash -c eval'])
    expect(trouver(un, 1, 'npm run build', false)).toBeNull()
    expect(trouver(un, 99, 'npm run build', true)).toBeNull()
  })
})
