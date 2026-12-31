import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from './fs-supprimer'
import { lancerAttente } from '../../shared/attente-fichier-reserve'
import { scriptHookGardes } from '../../shared/garde-git-destructeur'
import { BAIL_RESERVATION_MS } from '../../shared/reservation-fichiers'
import { autowinAppDataRoot, configureAutowinAppDataBase } from '../app/app-data'
import { refusReglageProd } from '../prod/prod-run-guard'
import { DELAI_COMMANDE_DEFAUT_MS } from '../providers/claude'
import {
  cheminRegistreReservations,
  refusPauseDeReservation,
  refusReservationEdition
} from './reservation-fichiers-app'

/*
 * UN FICHIER RÉSERVÉ QUI SE LIBÈRE RÉVEILLE L'AGENT QUI L'ATTEND.
 *
 * Tout est vrai : le script de contrôle des agents, le registre sur disque, git, et la commande
 * recopiée TELLE QUELLE du refus, lancée par un shell. Rien ici ne dépend des outils de l'app :
 * c'est la situation d'une étape de travail déléguée comme celle du chat.
 */
const REVEIL_MAX_MS = 5000
const dossiers: string[] = []
const enfants: ChildProcess[] = []
afterEach(async () => {
  configureAutowinAppDataBase(undefined)
  for (const e of enfants.splice(0)) if (e.exitCode === null) e.kill()
  await pause(200)
  for (const d of dossiers.splice(0)) supprimerArbre(d, { tentatives: 10, pauseMs: 200 })
})
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const refus = (sortie: string): string =>
  sortie ? (JSON.parse(sortie).hookSpecificOutput?.permissionDecisionReason ?? '') : ''
const gesteDe = (motif: string): string => {
  const m = motif.match(/node "[^"]+\.attendre\.mjs" \S+ "[^"]+"/)
  expect(m, motif).not.toBeNull()
  return m![0]
}

function banc() {
  const racine = realpathSync.native(mkdtempSync(join(tmpdir(), 'attente-reservee-')))
  dossiers.push(racine)
  const registre = join(racine, 'reservations.json')
  const projet = join(racine, 'projet')
  mkdirSync(projet)
  const git = (...args: string[]): void => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      cwd: projet,
      encoding: 'utf8'
    })
    expect(r.status, r.stderr).toBe(0)
  }
  git('init', '-q')
  const fichier = (nom: string): string => join(projet, nom)
  for (const nom of ['x.ts', 'y.ts', 'LISEZ [1].md']) writeFileSync(fichier(nom), 'base\n')
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  const agent = (fil: string) => {
    const dossier = mkdtempSync(join(racine, 'lancement-'))
    const script = join(dossier, 'garde.mjs')
    writeFileSync(script, scriptHookGardes(refusReglageProd), 'utf8')
    writeFileSync(join(dossier, 'reservation.json'), JSON.stringify({ fil, registre }))
    const appel = (tool_name: string, tool_input: unknown): string =>
      refus(
        spawnSync(process.execPath, [script], {
          input: JSON.stringify({ tool_name, tool_input, cwd: projet, session_id: fil }),
          encoding: 'utf8'
        }).stdout
      )
    return {
      editer: (nom: string): string => {
        const motif = appel('Edit', { file_path: fichier(nom) })
        if (!motif) writeFileSync(fichier(nom), `par ${fil} ${Math.random()}\n`)
        return motif
      },
      bash: (command: string, description?: string) => appel('Bash', { command, description })
    }
  }
  const lire = (suffixe = '') => JSON.parse(readFileSync(registre + suffixe, 'utf8'))
  /** Vieillit le bail d'un fil : il lui reste `resteMs`. */
  const vieillir = (fil: string, resteMs: number): void => {
    const r = lire()
    for (const v of Object.values(r) as { fil: string; at: number }[])
      if (v.fil === fil) v.at = Date.now() - BAIL_RESERVATION_MS + resteMs
    writeFileSync(registre, JSON.stringify(r))
  }
  return { racine, registre, projet, git, agent, lire, vieillir }
}

function attendre(commande: string) {
  // Sans intermédiaire : arrêter la commande arrête bien le processus qui attend.
  const [, script, fil, fichier] = commande.match(/^node "([^"]+)" (\S+) "([^"]+)"$/)!
  const enfant = spawn(process.execPath, [script, fil, fichier], { windowsHide: true })
  enfants.push(enfant)
  const etat = { sortie: '', enfant, fini: undefined as unknown as Promise<Fin> }
  enfant.stdout.on('data', (d) => (etat.sortie += d))
  enfant.stderr.on('data', (d) => (etat.sortie += d))
  etat.fini = new Promise((r) =>
    enfant.on('close', (code) => r({ code, a: Date.now(), sortie: etat.sortie }))
  )
  return etat
}
type Fin = { code: number | null; a: number; sortie: string }
type Attente = ReturnType<typeof attendre>
const inscrit = async (a: Attente): Promise<void> => {
  for (let i = 0; i < 100 && !a.sortie; i++) await pause(100)
  expect(a.sortie).toMatch(/J'attends/)
}
const enAttente = (a: Attente): boolean => a.enfant.exitCode === null

describe('attendre un fichier réservé', () => {
  it('le geste du refus, collé dans un shell, repart en moins de 5 s après le COMMIT', async () => {
    const b = banc()
    const [a, c] = [b.agent('conv-A'), b.agent('conv-B')]
    expect(a.editer('x.ts')).toBe('')
    const commande = gesteDe(c.editer('x.ts'))
    const shell = spawn(commande, { shell: true, windowsHide: true })
    enfants.push(shell)
    let sortie = ''
    shell.stdout.on('data', (d) => (sortie += d))
    const fini = new Promise<Fin>((r) =>
      shell.on('close', (code) => r({ code, a: Date.now(), sortie }))
    )
    for (let i = 0; i < 100 && !sortie; i++) await pause(100)
    await pause(2500)
    expect(shell.exitCode).toBeNull()
    b.git('commit', '-q', '-am', 'travail de A')
    const libre = Date.now()
    const fin = await fini
    expect(fin.code, fin.sortie).toBe(0)
    expect(fin.a - libre).toBeLessThan(REVEIL_MAX_MS)
    expect(c.editer('x.ts')).toBe('')
  }, 60_000)

  it('fichier redevenu propre sans commit : même réveil', async () => {
    const b = banc()
    b.agent('conv-A').editer('x.ts')
    const attente = attendre(gesteDe(b.agent('conv-B').editer('x.ts')))
    await inscrit(attente)
    await pause(2000)
    expect(enAttente(attente)).toBe(true)
    writeFileSync(join(b.projet, 'x.ts'), 'base\n')
    const libre = Date.now()
    const fin = await attente.fini
    expect(fin.code, fin.sortie).toBe(0)
    expect(fin.a - libre).toBeLessThan(REVEIL_MAX_MS)
  }, 60_000)

  it('repart en moins de 5 s après la FIN DU BAIL, fichier toujours non commité, et pas avant', async () => {
    const b = banc()
    b.agent('conv-A').editer('x.ts')
    const c = b.agent('conv-B')
    const attente = attendre(gesteDe(c.editer('x.ts')))
    await inscrit(attente)
    b.vieillir('conv-A', 4000)
    const echeance = Date.now() + 4000
    const fin = await attente.fini
    expect(fin.code, fin.sortie).toBe(0)
    expect(fin.a).toBeGreaterThanOrEqual(echeance - 50)
    expect(fin.a - echeance).toBeLessThan(REVEIL_MAX_MS)
    // Remis à B : A est refusé à son tour, B écrit et reprend un bail complet.
    expect(b.agent('conv-A').editer('x.ts')).toMatch(/conv-B : ce fil l'attendait/)
    expect(c.editer('x.ts')).toBe('')
    const [bail] = Object.values(b.lire()) as { at: number; attribue?: number }[]
    expect(bail.attribue).toBeUndefined()
    expect(Date.now() - bail.at).toBeLessThan(10_000)
  }, 60_000)

  it('nom en majuscules : la commande donnée par le refus d’une pause ne croit pas le fichier propre', async () => {
    const b = banc()
    b.agent('conv-A').editer('LISEZ [1].md')
    const c = b.agent('conv-B')
    c.editer('LISEZ [1].md')
    const attente = attendre(gesteDe(c.bash('sleep 600', 'Attendre la fin de la réservation')))
    await inscrit(attente)
    await pause(4500)
    expect(enAttente(attente)).toBe(true)
    b.git('commit', '-q', '-am', 'A')
    expect((await attente.fini).code).toBe(0)
  }, 60_000)

  it('deux demandeurs : le premier refusé reçoit le fichier, l’autre attend SON commit', async () => {
    const b = banc()
    const [a, c, d] = [b.agent('conv-A'), b.agent('conv-B'), b.agent('conv-C')]
    a.editer('x.ts')
    const gesteB = gesteDe(c.editer('x.ts'))
    const gesteC = gesteDe(d.editer('x.ts'))
    // C lance sa commande AVANT B : le rang vient du refus, pas du lancement.
    const deC = attendre(gesteC)
    await inscrit(deC)
    const deB = attendre(gesteB)
    await inscrit(deB)
    b.git('commit', '-q', '-am', 'A')
    expect((await deB.fini).code).toBe(0)
    await pause(4000)
    // Propre mais pas encore modifié par B : C ne doit pas partir pour autant.
    expect(enAttente(deC)).toBe(true)
    expect(c.editer('x.ts')).toBe('')
    await pause(4000)
    expect(enAttente(deC)).toBe(true)
    b.git('commit', '-q', '-am', 'B')
    const libre = Date.now()
    const fin = await deC.fini
    expect(fin.code, fin.sortie).toBe(0)
    expect(fin.a - libre).toBeLessThan(REVEIL_MAX_MS)
  }, 90_000)

  it('un premier demandeur dont la commande est morte ne retient pas le suivant', async () => {
    const b = banc()
    b.agent('conv-A').editer('x.ts')
    const deB = attendre(gesteDe(b.agent('conv-B').editer('x.ts')))
    await inscrit(deB)
    const deC = attendre(gesteDe(b.agent('conv-C').editer('x.ts')))
    await inscrit(deC)
    deB.enfant.kill()
    await deB.fini
    b.git('commit', '-q', '-am', 'A')
    const libre = Date.now()
    const fin = await deC.fini
    expect(fin.code, fin.sortie).toBe(0)
    expect(fin.a - libre).toBeLessThan(REVEIL_MAX_MS)
  }, 60_000)

  it('attente croisée : dite tout de suite aux DEUX, chacun avec le fichier à libérer', async () => {
    const b = banc()
    const [a, c] = [b.agent('conv-A'), b.agent('conv-B')]
    a.editer('x.ts')
    c.editer('y.ts')
    const deA = attendre(gesteDe(a.editer('y.ts')))
    await inscrit(deA)
    // Jumeau : A seul attend, rien de croisé encore.
    await pause(2500)
    expect(enAttente(deA)).toBe(true)
    const depart = Date.now()
    const [finB, finA] = await Promise.all([attendre(gesteDe(c.editer('x.ts'))).fini, deA.fini])
    expect([finA.code, finB.code], finA.sortie + finB.sortie).toEqual([5, 5])
    expect(Math.max(finA.a, finB.a) - depart).toBeLessThan(2 * REVEIL_MAX_MS)
    expect(finB.sortie).toMatch(/tu attends \S+x\.ts, tenu par conv-A.*Libère \S+y\.ts/s)
    expect(finA.sortie).toMatch(/tu attends \S+y\.ts, tenu par conv-B.*Libère \S+x\.ts/s)
  }, 60_000)

  it('redémarrage : la même commande retrouve sa place, même si le dossier du lancement a disparu', async () => {
    const b = banc()
    b.agent('conv-A').editer('x.ts')
    const commande = gesteDe(b.agent('conv-B').editer('x.ts'))
    const avant = attendre(commande)
    await inscrit(avant)
    const deC = attendre(gesteDe(b.agent('conv-C').editer('x.ts')))
    await inscrit(deC)
    avant.enfant.kill()
    await avant.fini
    expect(commande).not.toContain('lancement-')
    const reprise = attendre(commande)
    await inscrit(reprise)
    b.git('commit', '-q', '-am', 'A')
    const libre = Date.now()
    const fin = await reprise.fini
    expect(fin.code, fin.sortie).toBe(0)
    expect(fin.a - libre).toBeLessThan(REVEIL_MAX_MS)
    expect(enAttente(deC)).toBe(true)
  }, 60_000)
})

describe('pause lancée pour attendre une réservation', () => {
  // Formes relevées le 27/12, chemins réduits.
  const ATTENTES: [string, string?][] = [
    ['sleep 1290; date -u', 'Wait for README reservation to lapse'],
    ['sleep 35; date +%H:%M:%S', 'Wait the last seconds of the reservation'],
    ['date +%H:%M:%S; sleep 600; date +%H:%M:%S', 'Attendre la fin de la réservation du fichier'],
    [
      'grep -n "doit taper" lisez.md; sleep 300; date',
      'Find references then wait for reservation expiry'
    ],
    [
      'until [ "$(date -u +%H%M)" -ge 1345 ]; do sleep 15; done; echo "13:45 atteint, réservation de x.ts tombée"'
    ],
    [
      'cible=$(date -u -d "2026-12-27 13:11:15" +%s); until [ "$(date -u +%s)" -ge "$cible" ]; do sleep 15; done; date -u',
      'Wait until x reservation lapses'
    ],
    ['while [ -n "$(git status --porcelain -- x.ts)" ]; do sleep 10; done'],
    ['sleep 300; python corrige.py', 'Attend la réservation puis corrige']
  ]
  const LIBRES: [string, string?][] = [
    ['sleep 5; curl localhost'],
    ['sleep 240; tail -20 serie.out', 'Attendre la fin de la série de mesures'],
    ['until curl -s localhost:8080; do sleep 2; done', 'Wait for server'],
    ['sleep 40; npx vitest run reservation-fichiers.test.ts', 'Run reservation tests'],
    ['git commit -m "sleep 300 : réservation" -- y.ts'],
    ['git status --short', 'Voir la réservation']
  ]

  it('refusée avec le geste ; les autres pauses passent', () => {
    const b = banc()
    b.agent('conv-A').editer('x.ts')
    const c = b.agent('conv-B')
    c.editer('x.ts')
    for (const [commande, description] of ATTENTES)
      expect(gesteDe(c.bash(commande, description)), commande).toContain('conv-B')
    for (const [commande, description] of LIBRES)
      expect(c.bash(commande, description), commande).toBe('')
  }, 60_000)

  it('jumeau : sans fichier tenu par un autre, la même pause passe', () => {
    const b = banc()
    const a = b.agent('conv-A')
    a.editer('x.ts')
    expect(a.bash('sleep 600', 'Attendre la fin de la réservation de x.ts')).toBe('')
  })

  it('la commande d’attente se relance à l’identique sans passer pour une boucle', () => {
    const b = banc()
    b.agent('conv-A').editer('x.ts')
    const c = b.agent('conv-B')
    const geste = gesteDe(c.editer('x.ts'))
    for (let i = 0; i < 4; i++) expect(c.bash(geste)).toBe('')
    for (let i = 0; i < 2; i++) expect(c.bash('ls')).toBe('')
    expect(c.bash('ls')).toMatch(/Appel identique refusé/)
  })
})

describe('mêmes gestes par les commandes de l’app (edit_file, run)', () => {
  it('le refus d’edit_file donne une commande qui marche, et run refuse la pause', async () => {
    const b = banc()
    configureAutowinAppDataBase(join(b.racine, 'donnees'))
    mkdirSync(autowinAppDataRoot(), { recursive: true })
    const x = join(b.projet, 'x.ts')
    expect(refusReservationEdition('conv-A', x)).toBeUndefined()
    writeFileSync(x, 'par A\n')
    const geste = gesteDe(refusReservationEdition('conv-B', x)!)
    expect(existsSync(cheminRegistreReservations() + '.attendre.mjs')).toBe(true)
    expect(refusPauseDeReservation('conv-B', 'sleep 600 # réservation')?.toLowerCase()).toContain(
      geste.toLowerCase()
    )
    expect(refusPauseDeReservation('conv-B', 'sleep 600')).toBeUndefined()
    const attente = attendre(geste)
    await inscrit(attente)
    b.git('commit', '-q', '-am', 'A')
    expect((await attente.fini).code).toBe(0)
    expect(refusReservationEdition('conv-B', x)).toBeUndefined()
  }, 60_000)
})

describe('un fichier tenu longtemps', () => {
  it('rend la main avant que le CLI ne pousse la commande en arrière-plan', async () => {
    vi.useFakeTimers()
    try {
      let code: number | undefined
      void lancerAttente(
        () => ({ etat: 'attend', texte: '' }),
        () => () => undefined,
        ['reservations.json.attendre.mjs', 'conv-B', 'x.ts']
      ).then((c) => (code = c))
      await vi.advanceTimersByTimeAsync(DELAI_COMMANDE_DEFAUT_MS / 2)
      expect(code).toBeUndefined()
      // 30 s de marge : le démarrage du shell et de node compte dans le délai du CLI.
      await vi.advanceTimersByTimeAsync(DELAI_COMMANDE_DEFAUT_MS / 2 - 30_000)
      expect(code).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })
})
