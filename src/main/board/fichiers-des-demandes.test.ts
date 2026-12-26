import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { CarteDesBesoins } from '../../shared/carte-des-besoins'
import { cheminDansLeProjet } from '../../shared/ville'
import {
  cleDuTour,
  creerTriDesPresents,
  creerLecteurDesEcritures,
  fichiersDeLaDemande,
  type EcrituresParTour
} from './fichiers-des-demandes'

const PROJET = 'C:\\Dev\\Boutique'
const trace = (t: Record<string, unknown>): string =>
  JSON.stringify({
    conversationId: 'c1',
    turnId: 't1',
    source: 'chat_tool',
    workspaceRoot: 'c:/dev/boutique',
    ...t
  })

function lireDepuis(journaux: Record<string, string[]>): Promise<EcrituresParTour> {
  const racine = mkdtempSync(join(tmpdir(), 'ville-'))
  mkdirSync(join(racine, 'conversation-file-trace-spool'))
  for (const [nom, lignes] of Object.entries(journaux))
    writeFileSync(join(racine, 'conversation-file-trace-spool', nom), lignes.join('\n'))
  return creerLecteurDesEcritures({ racine }).lire()
}

describe('cheminDansLeProjet', () => {
  it('ramène au projet, garde la casse, et écarte ce qui est dehors ou fabriqué', () => {
    expect(cheminDansLeProjet('c:/dev/boutique', 'src/App.tsx', PROJET)).toBe('src/App.tsx')
    expect(cheminDansLeProjet('c:/dev', 'boutique/src/a.ts', PROJET)).toBe('src/a.ts')
    expect(cheminDansLeProjet('c:/dev/boutique', 'C:\\Dev\\Boutique\\b.ts', PROJET)).toBe('b.ts')
    expect(cheminDansLeProjet('c:/dev/boutique-2', 'src/a.ts', PROJET)).toBeNull()
    expect(cheminDansLeProjet('c:/dev/boutique', 'node_modules/x/a.js', PROJET)).toBeNull()
    expect(cheminDansLeProjet('c:/dev/boutique', '.autowin-tmp/a.mjs', PROJET)).toBeNull()
  })

  it('la copie de travail d’un fil porte déjà les chemins du projet', () => {
    const copie = 'c:/app/.autowin-data/autowin-os/copies-de-taches/conv-1'
    expect(cheminDansLeProjet(copie, 'src/a.ts', PROJET)).toBe('src/a.ts')
    expect(cheminDansLeProjet(copie, `${copie}/src/a.ts`, PROJET)).toBe('src/a.ts')
    expect(cheminDansLeProjet(copie, 'Boutique/src/a.ts', PROJET)).toBe('src/a.ts')
    expect(cheminDansLeProjet(copie, 'C:/Dev/Boutique/src/b.ts', PROJET)).toBe('src/b.ts')
  })
})

describe('le journal des écritures', () => {
  it('ne garde que les écritures prouvées, des trois journaux, malgré une ligne coupée', async () => {
    const lues = await lireDepuis({
      'events.archive.jsonl': [trace({ paths: ['a.ts'], pathLineFingerprints: { 'a.ts': ['x'] } })],
      'events.previous.jsonl': [trace({ paths: ['autre-fil.ts'] }), '{"conversationId":"c1'],
      'events.jsonl': [trace({ paths: ['b.ts'], nommeParCommande: true })]
    })
    expect(lues.get(cleDuTour('c1', 't1'))?.flatMap((e) => e.chemins)).toEqual(['a.ts', 'b.ts'])
  })

  it('une demande réunit ses tours, une orientation ne la ferme pas, la suivante si', async () => {
    const lues = await lireDepuis({
      'events.jsonl': ['t1', 't2', 't3'].map((turnId) =>
        trace({ turnId, paths: [`${turnId}.ts`, 'Commun.ts'], nommeParCommande: true })
      )
    })
    const fil = {
      id: 'c1',
      messages: [
        { role: 'user' },
        { role: 'assistant', turnId: 't1' },
        { role: 'user', orientation: true },
        { role: 'assistant', turnId: 't2' },
        { role: 'user' },
        { role: 'assistant', turnId: 't3' }
      ]
    }
    expect(fichiersDeLaDemande(fil, 0, lues, PROJET)).toEqual(['t1.ts', 'Commun.ts', 't2.ts'])
    expect(fichiersDeLaDemande(fil, 4, lues, PROJET)).toEqual(['t3.ts', 'Commun.ts'])
  })
})

describe('creerTriDesPresents', () => {
  it('garde ce qui existe dans le projet ou dans la copie du fil, retire les faux fichiers', async () => {
    const poses = new Set([
      join(PROJET, 'src/app.ts'),
      join('D:/donnees', 'copies-de-taches', 'c1', 'src/neuf.ts')
    ])
    const existe = vi.fn(async (chemin: string) => poses.has(chemin))
    const trier = creerTriDesPresents({ racine: 'D:/donnees', existe, maintenant: () => 1_000_000 })
    const demande = (fichiers: string[]): unknown => ({ conversationId: 'c1', fichiers })
    const carte = {
      projets: [
        {
          cle: PROJET,
          demandes: [demande(['src/app.ts', 'console.log', 'src/neuf.ts']), demande(['0,'])]
        }
      ]
    } as unknown as CarteDesBesoins
    const [projet] = (await trier(carte)).projets
    expect(projet.demandes.map((d) => d.fichiers)).toEqual([
      ['src/app.ts', 'src/neuf.ts'],
      undefined
    ])
    const sondes = existe.mock.calls.length
    await trier(carte)
    expect(existe).toHaveBeenCalledTimes(sondes)
  })
})
