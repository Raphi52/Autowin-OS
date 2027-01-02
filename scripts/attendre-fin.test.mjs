import { spawn } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = join(import.meta.dirname, 'attendre-fin.ps1')
let dossier
let journal
const ouverts = []

beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'attendre-fin-'))
  journal = join(dossier, 'travail.txt')
})
afterEach(() => {
  for (const enfant of ouverts.splice(0)) enfant.kill()
  rmSync(dossier, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const attendre = (...args) =>
  new Promise((rendre) => {
    const enfant = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args],
      { windowsHide: true }
    )
    let sortie = ''
    enfant.stdout.on('data', (d) => (sortie += d))
    enfant.stderr.on('data', (d) => (sortie += d))
    enfant.on('close', (code) => rendre({ code, sortie, fin: Date.now() }))
  })

/** Un travail qui tient le journal ouvert pendant `ms`, comme une commande redirigée. */
const travail = (ms, fichier = journal) => {
  // En ajout : un enfant lent à démarrer écraserait sinon ce que le test a déjà écrit dans le journal.
  const fd = openSync(fichier, 'a')
  const enfant = spawn(
    process.execPath,
    ['-e', `console.log('début');setTimeout(()=>console.log('terminé'),${ms})`],
    { stdio: ['ignore', fd, fd], windowsHide: true }
  )
  closeSync(fd)
  ouverts.push(enfant)
  const fini = new Promise((r) => enfant.on('close', () => r(Date.now())))
  return { enfant, fini }
}

describe.runIf(process.platform === 'win32')('attendre-fin', () => {
  it('rend la main à la fin du travail qui écrit le journal, pas avant', async () => {
    const { fini } = travail(8_000)
    const [r, arret] = await Promise.all([attendre(journal), fini])
    expect(r.code, r.sortie).toBe(0)
    expect(r.sortie).toContain('terminé')
    expect(r.fin).toBeGreaterThan(arret)
  }, 90_000)

  it('rend la main dès le motif, travail encore en cours', async () => {
    const { enfant } = travail(80_000)
    setTimeout(() => appendFileSync(journal, 'BILAN VERT\n'), 3_000)
    const r = await attendre(journal, '-Motif', '^BILAN (VERT|ROUGE)')
    expect(r.code, r.sortie).toBe(0)
    expect(enfant.exitCode).toBeNull()
  }, 90_000)

  it('dit que le travail tourne encore quand le délai est atteint', async () => {
    travail(80_000)
    expect((await attendre(journal, '-MaxMinutes', '0.05')).code).toBe(3)
  }, 90_000)

  // conv-606 : 22 min d'attente muette alors qu'un essai était déjà rouge dans le journal, puis tour coupé.
  it('rend la main dès un échec écrit, travail encore en cours', async () => {
    const { enfant } = travail(80_000)
    setTimeout(
      () =>
        appendFileSync(journal, '  RATÉ  test_a.gd :: test_b : 25/30\n  [116 s] test_a.gd ROUGE\n'),
      3_000
    )
    const r = await attendre(journal)
    expect(r.code, r.sortie).toBe(5)
    expect(r.sortie).toContain('RATÉ  test_a.gd')
    expect(r.sortie).toContain('-EchecsVus 2')
    expect(enfant.exitCode).toBeNull()
    // L'échec déjà lu ne coupe plus l'attente ; un nouveau, si.
    expect((await attendre(journal, '-EchecsVus', '2', '-MaxMinutes', '0.05')).code).toBe(3)
    appendFileSync(journal, ' FAIL  src/x.test.ts > y\n')
    expect((await attendre(journal, '-EchecsVus', '2')).code).toBe(5)
  }, 90_000)

  it("ne prend pas pour un échec un journal vert qui parle d'échecs", async () => {
    const { fini } = travail(5_000)
    appendFileSync(journal, '  ok  test_rouge.gd\n0 failed, 12 passed\nBILAN : 0 RATÉ\n')
    const [r] = await Promise.all([attendre(journal), fini])
    expect(r.code, r.sortie).toBe(0)
  }, 90_000)

  it('ne bloque jamais plus de 10 min sans rendre la main, et demande un point à l’utilisateur', async () => {
    expect(readFileSync(SCRIPT, 'utf8')).toMatch(/\[double\]\$MaxMinutes = 10,/)
    travail(80_000)
    const r = await attendre(journal, '-MaxMinutes', '0.05')
    expect(r.sortie).toContain('une phrase')
  }, 90_000)

  it('attend un processus par son numéro', async () => {
    // Bien plus long que le démarrage de PowerShell sur un poste chargé : sinon le processus est déjà fini.
    const { enfant, fini } = travail(25_000)
    const [r, arret] = await Promise.all([attendre('-Id', String(enfant.pid)), fini])
    expect(r.code, r.sortie).toBe(0)
    expect(r.fin).toBeGreaterThanOrEqual(arret)
  }, 90_000)

  it('rend la main quand un autre travail du même agent finit avant', async () => {
    const attendu = join(dossier, 'long.output')
    const autre = join(dossier, 'court.output')
    writeFileSync(join(dossier, 'deja-fini.output'), 'fini avant l’attente')
    const long = travail(80_000, attendu)
    // Assez long pour être encore en cours quand PowerShell a démarré.
    const court = travail(25_000, autre)
    const [r, arret] = await Promise.all([attendre(attendu), court.fini])
    expect(r.code, r.sortie).toBe(5)
    expect(r.sortie).toContain('court.output')
    expect(r.sortie).toContain('terminé')
    expect(r.sortie).not.toContain('deja-fini')
    expect(r.fin).toBeGreaterThan(arret)
    expect(long.enfant.exitCode).toBeNull()
  }, 90_000)

  it("refuse tout de suite d'attendre le journal de la commande qui l'appelle", async () => {
    const fd = openSync(journal, 'w')
    const enfant = spawn(
      'cmd',
      [
        '/d',
        '/c',
        `powershell -NoProfile -ExecutionPolicy Bypass -File ${SCRIPT} ${journal} -MaxMinutes 0.5 | more`
      ],
      { stdio: ['ignore', fd, fd], windowsHide: true, windowsVerbatimArguments: true }
    )
    closeSync(fd)
    ouverts.push(enfant)
    await new Promise((r) => enfant.on('close', r))
    expect(readFileSync(journal, 'utf8')).toContain('ta propre commande')
  }, 90_000)

  it('ne recopie pas ce journal dans lui-même : chaque ligne lue en ajouterait une à lire', async () => {
    writeFileSync(journal, 'ligne déjà écrite par la commande\n'.repeat(40))
    const fd = openSync(journal, 'a')
    const enfant = spawn(
      'cmd',
      ['/d', '/c', `powershell -NoProfile -ExecutionPolicy Bypass -File ${SCRIPT} ${journal}`],
      { stdio: ['ignore', fd, fd], windowsHide: true, windowsVerbatimArguments: true }
    )
    closeSync(fd)
    ouverts.push(enfant)
    const code = await new Promise((r) => {
      enfant.on('close', r)
      // Sans la garde, la recopie ne finit jamais : on l'arrête dès que le journal a grossi.
      const guet = setInterval(() => {
        if (statSync(journal).size < 100_000) return
        clearInterval(guet)
        spawn('taskkill', ['/PID', String(enfant.pid), '/T', '/F'], { windowsHide: true })
      }, 200)
      enfant.on('close', () => clearInterval(guet))
    })
    const ecrit = readFileSync(journal, 'utf8')
    expect(ecrit.split('ligne déjà écrite').length - 1).toBe(40)
    expect(ecrit).toContain('ta propre commande')
    expect(code).toBe(2)
  }, 90_000)

  it('ne fait pas passer un journal absent pour un travail fini', async () => {
    expect((await attendre(join(dossier, 'absent.txt'), '-MaxMinutes', '0.02')).code).toBe(2)
    writeFileSync(journal, '')
    expect((await attendre()).code).toBe(2)
  }, 90_000)
})
