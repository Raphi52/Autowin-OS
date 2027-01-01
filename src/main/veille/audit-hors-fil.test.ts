import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { appels, evaluer, lireLeCode } from '../app/structure-du-code.test-helpers'
import { candidatsInternesDuDepot, lireRegistreDesMurs } from './audit-depot'
import { candidatsInternesHorsFil, type DemandeAudit, type FilAudit } from './audit-hors-fil'

const MAINTENANT = '2026-12-25T08:00:00.000Z'
let racine = ''
let workerConstruit = ''

beforeAll(async () => {
  racine = mkdtempSync(join(tmpdir(), 'audit hors fil é-'))
  workerConstruit = join(racine, 'audit-depot-worker.cjs')
  // Le vrai fil, construit comme l'app le construit : un seul fichier, sans Electron.
  await build({
    entryPoints: [resolve('src/main/veille/audit-depot-worker.ts')],
    outfile: workerConstruit,
    bundle: true,
    platform: 'node',
    format: 'cjs'
  })
})
// Pas `rmSync` : sur un chemin accentué, il ne supprime rien et ne le dit pas (Node 24, Windows).
afterAll(() => supprimerArbre(racine))

const vraiFil = (workerData: DemandeAudit): FilAudit => new Worker(workerConstruit, { workerData })

function depot(nom: string, fichiers: Record<string, string>): string {
  const dossier = join(racine, nom)
  mkdirSync(dossier, { recursive: true })
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    mkdirSync(dirname(join(dossier, chemin)), { recursive: true })
    writeFileSync(join(dossier, chemin), contenu, 'utf8')
  }
  return dossier
}

describe('audit du dépôt dans un fil séparé', () => {
  it('rend les mêmes candidats que le calcul direct', async () => {
    const jouet = depot('nominal', {
      // Une vue qu'aucun fichier ne monte : un défaut que le détecteur reconnaît.
      'src/renderer/src/components/OrphelineView.tsx':
        'export function OrphelineView(): null {\n  return null\n}\n',
      'src/renderer/src/App.tsx': 'const x = 1\n'
    })
    const cheminDesMurs = join(jouet, 'murs.json')
    const attendu = candidatsInternesDuDepot(jouet, { maintenant: MAINTENANT, murs: {} })
    expect(attendu.length).toBeGreaterThan(0)
    const journal = vi.fn()
    await expect(
      candidatsInternesHorsFil(
        { racine: jouet, cheminDesMurs, maintenant: MAINTENANT },
        { creer: vraiFil, journal }
      )
    ).resolves.toEqual(attendu)
    expect(journal).not.toHaveBeenCalled()
  })

  it.each([
    ['absent', undefined],
    ['vide', ''],
    ['illisible', '{ pas du json'],
    ['mal formé', '[1, 2]']
  ])('registre des murs %s : l’audit continue sans mur', async (nom, contenu) => {
    const jouet = depot(`murs-${nom}`, { 'src/main/index.ts': 'const a = 1\n' })
    const cheminDesMurs = join(jouet, 'murs.json')
    if (contenu !== undefined) writeFileSync(cheminDesMurs, contenu, 'utf8')
    expect(lireRegistreDesMurs(cheminDesMurs)).toEqual({})
    const journal = vi.fn()
    const attendu = candidatsInternesDuDepot(jouet, { maintenant: MAINTENANT })
    await expect(
      candidatsInternesHorsFil(
        { racine: jouet, cheminDesMurs, maintenant: MAINTENANT },
        { creer: vraiFil, journal }
      )
    ).resolves.toEqual(attendu)
    expect(journal).not.toHaveBeenCalled()
  })

  it('un dossier sans src ni scripts ne donne ni candidat ni erreur', async () => {
    const journal = vi.fn()
    const jouet = depot('sans-code', { 'lisez-moi.txt': 'rien' })
    await expect(
      candidatsInternesHorsFil(
        { racine: jouet, cheminDesMurs: join(jouet, 'murs.json') },
        { creer: vraiFil, journal }
      )
    ).resolves.toEqual([])
    expect(journal).not.toHaveBeenCalled()
  })
})

describe('un fil en panne ne bloque pas la passe et ne ramène pas la lecture ici', () => {
  class FauxFil extends EventEmitter implements FilAudit {
    terminate = vi.fn(async () => 0)
  }
  const demande = { racine: 'C:/inexistant', cheminDesMurs: 'C:/inexistant/murs.json' }

  it.each<[string, (fil: FauxFil) => void, RegExp]>([
    ['réponse mal formée', (f) => f.emit('message', { candidats: 'non' }), /mal formée/],
    ['candidat sans titre', (f) => f.emit('message', { candidats: [{}] }), /mal formée/],
    ['erreur du fil', (f) => f.emit('error', new Error('boum')), /boum/],
    ['arrêt sans réponse', (f) => f.emit('exit', 1), /code 1/],
    ['silence', () => undefined, /aucune réponse après 30 ms/]
  ])('%s : aucun candidat, échec journalisé, fil fermé', async (_nom, agir, motif) => {
    const fil = new FauxFil()
    const journal = vi.fn()
    const attente = candidatsInternesHorsFil(demande, { creer: () => fil, delaiMs: 30, journal })
    agir(fil)
    await expect(attente).resolves.toEqual([])
    expect(journal).toHaveBeenCalledTimes(1)
    expect(journal.mock.calls[0][0]).toMatch(motif)
    expect(fil.terminate).toHaveBeenCalledTimes(1)
  })

  it('un fil qui ne se crée pas : même issue', async () => {
    const journal = vi.fn()
    await expect(
      candidatsInternesHorsFil(demande, {
        creer: () => {
          throw new Error('fichier absent')
        },
        journal
      })
    ).resolves.toEqual([])
    expect(journal.mock.calls[0][0]).toMatch(/fichier absent/)
  })
})

// Interdiction : nul autre fichier n'importe cette lecture, qui figeait la fenêtre. Aucun appel ne le montre.
it('SITE D’APPEL : seul le fil séparé charge la lecture du dépôt', () => {
  const fautifs = readdirSync('src/main', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .filter((f) => /from '[^']*\/audit-depot'/.test(readFileSync(join('src/main', f), 'utf8')))
    .map((f) => f.replace(/\\/g, '/'))
  expect(fautifs).toEqual(['veille/audit-depot-worker.ts'])
})

it('la passe planifiée tire ses candidats internes du fil séparé', async () => {
  // `registerChatIpc` démarre tout le chat : la passe qu'il donne au planificateur est prise et jouée.
  const passe = appels(lireLeCode('src/main/ipc/chat-veille.ts'), 'unePasseALaFois')
    .map((appel) => appel.arguments![0]!)
    .find((argument) => appels(argument, 'executerPasse').length === 1)
  const horsFil = vi.fn(async () => ['candidat'])
  const executerPasse = vi.fn(async (_deps: Record<string, unknown>) => 'bilan')
  const jouer = evaluer(passe!, {
    genererCandidatsInternesVisibles: async () => undefined,
    executerPasse,
    candidatsInternesHorsFil: horsFil,
    os: { executionWorkspace: 'depot' },
    mursStorePath: () => 'murs.json'
  }) as () => Promise<unknown>
  await expect(jouer()).resolves.toBe('bilan')
  expect(horsFil).toHaveBeenCalledWith({ racine: 'depot', cheminDesMurs: 'murs.json' })
  expect(executerPasse.mock.calls[0]?.[0]).toMatchObject({ candidatsInternes: ['candidat'] })
})
