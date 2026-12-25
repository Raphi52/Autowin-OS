import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import {
  hydraterClesFournisseurs,
  lecteurWindows,
  rechargerEnv,
  VARIABLES_RECHARGEABLES
} from './env-reload'
import { avecProfilAcme } from '../profil/identite-entreprise.test-helpers'
import { verifyTimeoutMs, VERIFY_TIMEOUT_MS } from '../commands/verify-command'
import { sharedBrainOrigin } from '../brain/brain-paths'

/**
 * CE QUE CE TEST PROUVE : le plafond de `verify` change SANS redemarrage.
 *
 * DEFAUT VECU : `setx AUTOWIN_VERIFY_TIMEOUT_MS 86400000` a reussi (exit 0, valeur
 * relue dans `HKCU\Environment`) et le processus principal a continue de couper a 600 s, parce que
 * `process.env` est fige au lancement. La valeur existait, personne ne la lisait.
 *
 * ENTREE QUI DOIT FAIRE ECHOUER CE TEST SI LA CORRECTION EST FAUSSE : une valeur persistee
 * DIFFERENTE de celle du processus (ici `86400000` alors que l'env courant ne porte rien). Une
 * correction qui se contenterait de relire `process.env`, ou qui n'ecrirait pas la valeur lue,
 * laisserait `verifyTimeoutMs` a `VERIFY_TIMEOUT_MS` (600 000) et ce test tomberait rouge.
 */
afterEach(() => {
  delete process.env.AUTOWIN_VERIFY_TIMEOUT_MS
})

describe('reload_env — recharger une variable a chaud', () => {
  it('fait changer le plafond de verify sans redemarrer le processus', async () => {
    const env = {} as NodeJS.ProcessEnv
    expect(verifyTimeoutMs(env)).toBe(VERIFY_TIMEOUT_MS)

    const issue = await rechargerEnv('AUTOWIN_VERIFY_TIMEOUT_MS', {
      env,
      lecteur: () => '86400000'
    })

    expect(issue.change).toBe(true)
    expect(issue.apres).toBe('86400000')
    expect(env.AUTOWIN_VERIFY_TIMEOUT_MS).toBe('86400000')
    expect(verifyTimeoutMs(env)).toBe(86_400_000)
  })

  it('ne bouge pas quand la valeur persistée est identique', async () => {
    const env = { AUTOWIN_VERIFY_TIMEOUT_MS: '86400000' } as NodeJS.ProcessEnv
    const issue = await rechargerEnv('AUTOWIN_VERIFY_TIMEOUT_MS', {
      env,
      lecteur: () => '86400000'
    })
    expect(issue.change).toBe(false)
    expect(verifyTimeoutMs(env)).toBe(86_400_000)
  })

  it('rend la main sans rien changer quand rien n’est persisté', async () => {
    const env = {} as NodeJS.ProcessEnv
    const issue = await rechargerEnv('AUTOWIN_VERIFY_TIMEOUT_MS', { env, lecteur: () => undefined })
    expect(issue.change).toBe(false)
    expect(env.AUTOWIN_VERIFY_TIMEOUT_MS).toBeUndefined()
    expect(verifyTimeoutMs(env)).toBe(VERIFY_TIMEOUT_MS)
  })

  it('refuse toute variable hors liste blanche — le modèle ne choisit pas la cible', async () => {
    const env = { PATH: 'inchangé' } as NodeJS.ProcessEnv
    await expect(rechargerEnv('PATH', { env, lecteur: () => 'malveillant' })).rejects.toThrow(
      /non rechargeable/i
    )
    await expect(rechargerEnv('', { env, lecteur: () => 'x' })).rejects.toThrow(/non rechargeable/i)
    expect(env.PATH).toBe('inchangé')
    expect(VARIABLES_RECHARGEABLES).toContain('AUTOWIN_VERIFY_TIMEOUT_MS')
  })

  /**
   * DEFAUT VECU (2026-09-03) : le service Brain ecoutait 8766, le processus principal
   * retombait sur le defaut 8765 parce que `ACME_BRAIN_ORIGIN` n'etait persistee NULLE PART —
   * elle ne vivait que dans le shell ou elle avait ete tapee. Chaque `brain_query` rendait
   * « indisponible » en 15 ms (connexion refusee), et l'origine n'etait pas rechargeable : la
   * seule issue etait un redemarrage complet de l'app.
   *
   * ENTREE QUI FAIT ECHOUER CE TEST SI LA CORRECTION EST FAUSSE : une origine persistee (8766)
   * differente de celle du processus (8765). Sans l'ajout a la liste blanche, `rechargerEnv` leve
   * « Variable non rechargeable » et `sharedBrainOrigin` reste sur 8765.
   */
  it('rebranche le canal Brain a chaud quand le port persiste diverge du processus', async () => {
    const env = avecProfilAcme({ ACME_BRAIN_ORIGIN: 'http://127.0.0.1:8765' })
    expect(sharedBrainOrigin(env)).toBe('http://127.0.0.1:8765')

    const issue = await rechargerEnv('ACME_BRAIN_ORIGIN', {
      env,
      lecteur: (nom) => (nom === 'ACME_BRAIN_ORIGIN' ? 'http://127.0.0.1:8766' : undefined)
    })

    expect(issue.change).toBe(true)
    expect(sharedBrainOrigin(env)).toBe('http://127.0.0.1:8766')
  })

  it('sans profil d entreprise, un ancien nom reste hors de la liste blanche', async () => {
    await expect(
      rechargerEnv('ACME_BRAIN_ORIGIN', { env: {}, lecteur: () => 'http://127.0.0.1:8766' })
    ).rejects.toThrow(/non rechargeable/)
  })

  /**
   * SANS CE TEST, tout le reste passe avec un lecteur qui ne lit RIEN : mesure du 2026-08-29, un
   * backslash mange par l'ecriture du fichier (`HKCU\Environment` devenu `HKCUEnvironment`)
   * faisait echouer chaque `reg query` en silence — six tests verts, zero lecture reelle.
   *
   * `Path` est la seule valeur dont l'existence dans `HKCU\Environment` est garantie sur un poste
   * Windows utilisateur ; elle est LUE, jamais rechargee (hors liste blanche).
   */
  it('lit réellement le registre utilisateur (sinon tout le reste est un faux-vert)', async () => {
    if (process.platform !== 'win32') return
    expect(await lecteurWindows('Path')).toBeTruthy()
    expect(await lecteurWindows('AUTOWIN_VARIABLE_QUI_NEXISTE_PAS')).toBeUndefined()
  })

  it('est exposée comme commande et applique la valeur au process courant', async () => {
    const bus = new AppCommandBus({ executionWorkspace: process.cwd() } as never, () => undefined)

    const result = await bus.exec('reload_env', { nom: 'AUTOWIN_VERIFY_TIMEOUT_MS' })

    expect(result.ok).toBe(true)
    const data = result.data as { nom: string; apres?: string; detail: string }
    expect(data.nom).toBe('AUTOWIN_VERIFY_TIMEOUT_MS')
    // La valeur vient de l'OS, pas du test : on prouve seulement que ce qui est LU atterrit dans
    // `process.env` et pilote le plafond effectif, sans redemarrage.
    if (data.apres !== undefined) {
      expect(process.env.AUTOWIN_VERIFY_TIMEOUT_MS).toBe(data.apres)
      expect(verifyTimeoutMs(process.env)).toBe(Number(data.apres))
    } else {
      expect(data.detail).toMatch(/aucune valeur persistée/i)
    }
  })

  it('refuse par la commande une variable hors liste blanche', async () => {
    const bus = new AppCommandBus({ executionWorkspace: process.cwd() } as never, () => undefined)
    const result = await bus.exec('reload_env', { nom: 'PATH' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/non rechargeable/i)
  })
})

describe('hydraterClesFournisseurs', () => {
  it('reprend une clé absente du processus, sans écraser une clé présente', async () => {
    const env: NodeJS.ProcessEnv = { MISTRAL_API_KEY: 'deja' }
    const lireRegistre = vi.fn(
      async () =>
        new Map([
          ['NVIDIA_API_KEY', 'cle-os'],
          ['MISTRAL_API_KEY', 'autre']
        ])
    )
    const noms = ['MISTRAL_API_KEY', 'NVIDIA_API_KEY', 'CEREBRAS_API_KEY']
    const repris = await hydraterClesFournisseurs(noms, { env, lireRegistre })
    // Deux clés absentes, UNE lecture du registre : une par clé figeait l'app d'autant.
    expect(lireRegistre).toHaveBeenCalledTimes(1)
    expect(repris).toEqual(['NVIDIA_API_KEY'])
    expect(env.NVIDIA_API_KEY).toBe('cle-os')
    expect(env.MISTRAL_API_KEY).toBe('deja')
    expect(env.CEREBRAS_API_KEY).toBeUndefined()
  })

  it('ne lit pas le registre quand toutes les clés sont déjà là', async () => {
    const lireRegistre = vi.fn(async () => new Map<string, string>())
    const env: NodeJS.ProcessEnv = { MISTRAL_API_KEY: 'deja' }
    expect(await hydraterClesFournisseurs(['MISTRAL_API_KEY'], { env, lireRegistre })).toEqual([])
    expect(lireRegistre).not.toHaveBeenCalled()
  })

  it('n’écrase pas une clé posée pendant la lecture du registre', async () => {
    const env: NodeJS.ProcessEnv = {}
    const lireRegistre = async (): Promise<Map<string, string>> => {
      env.MISTRAL_API_KEY = 'posee-entre-temps'
      return new Map([['MISTRAL_API_KEY', 'cle-os']])
    }
    expect(await hydraterClesFournisseurs(['MISTRAL_API_KEY'], { env, lireRegistre })).toEqual([])
    expect(env.MISTRAL_API_KEY).toBe('posee-entre-temps')
  })
})

/**
 * Le site d'appel compte autant que la fonction : le relevé des gels nommait aussi
 * src/main/ipc/chat.ts, qui lançait `reg` lui-même.
 */
describe('aucune lecture bloquante du registre dans le processus principal', () => {
  it('aucun fichier de src/main ne lance `reg` en bloquant', () => {
    const racine = join(__dirname, '..')
    const fautifs = readdirSync(racine, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
      .filter((f) =>
        /(?:execFileSync|spawnSync|execSync)\(\s*['"`]reg(?:\.exe)?\b/.test(
          readFileSync(join(racine, f), 'utf8')
        )
      )
    expect(fautifs).toEqual([])
  })
})
