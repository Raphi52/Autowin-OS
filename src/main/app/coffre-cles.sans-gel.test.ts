import * as childProcess from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arreterFilDExecution } from '../gel/execution-hors-fil'
import { importerLeCoffreAuDemarrage } from '../ipc/coffre-cles'
import { creerCoffre, type OptionsCoffre } from './coffre-cles'
import { CLE_ENV_UTILISATEUR, variablesDuRegistre } from './env-reload'

/**
 * L'IMPORT DES CLÉS AU DÉMARRAGE NE TIENT PAS LA FENÊTRE. Deux `reg query` lancés en bloquant l'ont
 * figée 7,5 s juste après son affichage (`gels.jsonl`, 2026-12-25 10:07:53).
 */
const racine = vi.hoisted(() => ({ dossier: '' }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
// La garde d'expéditeur charge Electron ; l'import au démarrage ne passe pas par elle.
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))
// Le coffre du processus : jamais celui du poste.
vi.mock('./app-data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./app-data')>()),
  autowinAppDataRoot: () => racine.dossier
}))
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return { ...original, execFileSync: vi.fn(original.execFileSync) }
})

beforeEach(() => {
  racine.dossier = mkdtempSync(join(tmpdir(), 'coffre-sans-gel-'))
  vi.mocked(childProcess.execFileSync).mockClear()
})
afterEach(() => rmSync(racine.dossier, { recursive: true, force: true }))
afterAll(() => arreterFilDExecution())

function coffre(options: Partial<OptionsCoffre> = {}): ReturnType<typeof creerCoffre> {
  return creerCoffre({
    chemin: () => join(racine.dossier, 'coffre.bin'),
    // Chiffrement transparent : ce fichier prouve l'ordre et le fil, pas le secret.
    chiffrement: () => ({
      isEncryptionAvailable: () => true,
      encryptString: (texte) => Buffer.from(texte),
      decryptString: (octets) => octets.toString()
    }),
    env: {},
    ...options
  })
}

describe('import des clés du poste — sans gel', () => {
  it('au démarrage, ne lance aucun processus bloquant et rend compte en une ligne', async () => {
    const lignes: string[] = []
    await importerLeCoffreAuDemarrage((ligne) => lignes.push(ligne))
    expect(lignes).toHaveLength(1)
    expect(childProcess.execFileSync).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'win32')(
    'lit réellement le registre, sans appel bloquant ; clé absente → table vide',
    async () => {
      const variables = await variablesDuRegistre(CLE_ENV_UTILISATEUR)
      expect([...variables.keys()].map((nom) => nom.toUpperCase())).toContain('PATH')
      expect((await variablesDuRegistre(String.raw`HKCU\CleAbsenteAutowin`)).size).toBe(0)
      expect(childProcess.execFileSync).not.toHaveBeenCalled()
    },
    60_000
  )

  it('garde une clé saisie pendant la lecture du registre', async () => {
    let rendre = (): void => undefined
    const attente = new Promise<Map<string, string>>((resolve) => {
      rendre = () => resolve(new Map([['GROQ_API_KEY', 'valeur-du-poste-0001']]))
    })
    const c = coffre({ lireRegistre: () => attente })
    const importEnCours = c.importerDuPoste()
    c.ajouterCle('MISTRAL_API_KEY', 'saisie-entre-temps-0002')
    rendre()
    expect(await importEnCours).toEqual({ ajoutees: 1, misesAJour: 0, ignorees: 0 })
    expect(c.valeursPourAgent([])).toEqual({
      GROQ_API_KEY: 'valeur-du-poste-0001',
      MISTRAL_API_KEY: 'saisie-entre-temps-0002'
    })
  })
})
