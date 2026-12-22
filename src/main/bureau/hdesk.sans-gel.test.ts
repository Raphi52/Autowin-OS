import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { dependancesCreation } from './hdesk-gestion'
import { CapteurHdesk, type LanceurCapture } from './hdesk-tv'

/**
 * SUIVRE UN BUREAU CACHÉ NE TIENT PAS LA FENÊTRE. Le fil relit les fiches et l'image de ses bureaux tant
 * qu'un agent y travaille, et attend le verdict du lanceur en relisant son fichier : 60 s figées en deux
 * jours, dont 32 pour ce seul verdict (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    readFileSync: vi.fn(original.readFileSync),
    existsSync: vi.fn(original.existsSync),
    readdirSync: vi.fn(original.readdirSync)
  }
})

const nettoyer: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const f of nettoyer.splice(0).reverse()) await f()
})
const dossierNeuf = (nom: string): string => {
  const d = mkdtempSync(join(tmpdir(), nom))
  nettoyer.push(() => supprimerArbre(d))
  return d
}
const espions = (): Array<ReturnType<typeof vi.fn>> =>
  [fs.readFileSync, fs.existsSync, fs.readdirSync] as unknown as Array<ReturnType<typeof vi.fn>>
const oublier = (): void => espions().forEach((e) => e.mockClear())
const lecturesDans = (dossier: string): string[] =>
  espions().flatMap((e) =>
    e.mock.calls.map(([chemin]) => String(chemin)).filter((chemin) => chemin.startsWith(dossier))
  )

/** Le processus de capture : rend la liste, et pose l'image demandée. */
const lancer: LanceurCapture = () => {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const proc = Object.assign(new EventEmitter(), { stdout, stdin, killed: false, kill: () => true })
  stdin.setEncoding('utf8')
  stdin.on('data', (ligne: string) => {
    const [ordre, , png] = ligne.trim().split(' ')
    if (ordre === 'list') stdout.write('{"bureaux":["vivant"]}\n')
    if (ordre === 'shot') {
      writeFileSync(png, 'image')
      stdout.write('{"width":4,"height":3}\n')
    }
  })
  setTimeout(() => stdout.write('{"pret":true}\n'), 5)
  return proc as unknown as ChildProcessWithoutNullStreams
}

describe('bureaux cachés — sans gel', () => {
  it('la liste d’un fil lit et purge les fiches sans attendre le disque', async () => {
    const reg = dossierNeuf('tv-sans-gel-')
    for (const id of ['vivant', 'mort'])
      writeFileSync(join(reg, `${id}.json`), JSON.stringify({ id, conversationId: 'conv-1' }))
    writeFileSync(join(reg, 'mort.gestes.jsonl'), '{}\n')
    const capteur = new CapteurHdesk(tmpdir(), reg, { lancer })
    nettoyer.push(() => capteur.detruire())
    oublier()
    expect((await capteur.bureaux('conv-1')).map((b) => b.id)).toEqual(['vivant'])
    expect(await capteur.bureaux('conv-sans-bureau')).toEqual([])
    expect(lecturesDans(reg)).toEqual([])
    expect(fs.existsSync(join(reg, 'mort.json'))).toBe(false)
    expect(fs.existsSync(join(reg, 'mort.gestes.jsonl'))).toBe(false)
  })

  it('l’image d’un bureau se lit sans attendre le disque', async () => {
    const reg = dossierNeuf('tv-sans-gel-')
    const capteur = new CapteurHdesk(tmpdir(), reg, { lancer })
    nettoyer.push(() => capteur.detruire())
    oublier()
    const image = await capteur.image('vivant')
    expect(image).toMatchObject({ statut: 'ok', width: 4, height: 3 })
    expect((image as { dataUrl: string }).dataUrl).toContain(
      Buffer.from('image').toString('base64')
    )
    expect(lecturesDans(tmpdir()).filter((chemin) => chemin.endsWith('.png'))).toEqual([])
  })

  it('le verdict du lanceur se relit sans attendre le disque', async () => {
    const d = dossierNeuf('statut-sans-gel-')
    const statut = join(d, 'statut.json')
    const { lire } = dependancesCreation()
    oublier()
    expect(await lire(statut)).toBeNull()
    writeFileSync(statut, '{"code":0}')
    expect(await lire(statut)).toBe('{"code":0}')
    expect(lecturesDans(d)).toEqual([])
  })
})
