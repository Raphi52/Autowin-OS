import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import { appelUnique, lireLeCode } from '../app/structure-du-code.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { scriptHookGardes } from '../../shared/garde-git-destructeur'
import { refusReglageProd } from '../prod/prod-run-guard'
import { envFiletElectronAgent, gardeNpmDuDepot, gardeNpmDuLancement, reglagesCliAutowin } from './claude'
import { cliAuMoins, jouerLeVraiCli, VERSION, type ResultatOutil } from './vrai-cli.harness'

/** Le garde npm RÉEL du dépôt Autowin (`scripts/garde-npm-modules.mjs`). */
const VRAI_GARDE_NPM = resolve(__dirname, '..', '..', '..', 'scripts', 'garde-npm-modules.mjs')

/**
 * GARDE DES AGENTS QUI PLANTE = COMMANDE REFUSÉE (`onFailure: "block"`, CLI ≥ 2.1.295).
 *
 * MESURÉ le 2026-10-13 sur le CLI 2.1.296 installé, avec ce banc : un script de garde qui lève une
 * exception sort en code 1, que le CLI traite comme une « erreur non bloquante » — la commande de
 * l'agent s'exécutait quand même (fichier témoin créé). Une garde en panne (script tronqué, bug de
 * sérialisation, module introuvable) laissait donc passer TOUT ce qu'elle devait refuser, en silence.
 * Le CHANGELOG embarqué du CLI (2.1.295) : « a hook that can't start, times out, or exits with an
 * unexpected code blocks the action instead of letting it through ».
 *
 * Compatibilité mesurée le même jour sur les CLI 2.1.275 et 2.1.280 (Claude Desktop) : la clé y est
 * ignorée — la garde tourne et son refus JSON bloque toujours. Ils ne gagnent pas la protection,
 * ils ne perdent rien.
 *
 * Le banc : un FAUX serveur d'API Anthropic local répond « appelle l'outil shell » ; le VRAI CLI
 * tourne avec les réglages produits par `reglagesCliAutowin` (le code de production, pas un miroir).
 * Aucun appel modèle réel, aucun réseau : déterministe, ~1 s par lancement.
 */

/** `onFailure` n'existe qu'à partir du CLI 2.1.295 (CHANGELOG embarqué). */
const CLI_AVEC_ONFAILURE = cliAuMoins(2, 1, 295)

const avant = (p: string): string => p.split('\\').join('/')

/**
 * Lance le VRAI CLI, avec les réglages de `reglagesCliAutowin(garde)`, sur un tour où le « modèle »
 * demande `echo x > <témoin>`. Rend ce que le CLI a renvoyé comme résultat d'outil et si le témoin existe.
 */
async function tourAvecGarde(
  scriptGarde: string,
  /**
   * Le garde npm : un CONTENU de script (écrit dans le dossier du banc), `{ chemin }` d'un script
   * existant, ou une fonction qui reçoit le dossier de réglages du lancement et rend le chemin.
   */
  gardeNpm?: string | { chemin: string } | ((dossierReglages: string) => Promise<string | undefined>),
  /** `Monitor` : le « modèle » lance la commande témoin par une surveillance (lot 5). */
  outil?: 'Monitor'
): Promise<{ temoinCree: boolean; resultat?: ResultatOutil; sortie: string }> {
  // Le dossier du banc EST un dossier de réglages d'agent : il en porte le préfixe. Effet voulu : le
  // nettoyeur de fin de suite (`tests/temp-cleanup.ts`, `PREFIXES_VIVANTS_DE_LAPP`) l'épargne. Mesuré
  // le 2026-10-13 : sous un préfixe `autowin-*` ordinaire, ses scripts disparaissaient en plein test
  // (« Cannot find module …/garde.mjs ») pendant que d'autres conversations jouaient leur suite sur le
  // poste. Cause réelle, hors de ce fichier : ce nettoyeur supprime par date de naissance, sans savoir
  // si une AUTRE suite utilise encore le dossier.
  const dir = mkdtempSync(join(tmpdir(), 'autowin-os-settings-'))
  try {
    const garde = join(dir, 'garde.mjs')
    writeFileSync(garde, scriptGarde, 'utf8')
    let npm: string | undefined
    if (typeof gardeNpm === 'string') {
      npm = join(dir, 'garde-npm-modules.mjs')
      writeFileSync(npm, gardeNpm, 'utf8')
    } else if (typeof gardeNpm === 'function') npm = await gardeNpm(dir)
    else if (gardeNpm) npm = gardeNpm.chemin
    const temoin = avant(join(dir, 'temoin.txt'))
    const settings = join(dir, 'settings.json')
    writeFileSync(settings, JSON.stringify(reglagesCliAutowin(garde, npm)), 'utf8')

    const { resultats, sortie } = await jouerLeVraiCli({
      dir,
      settings,
      cwd: dir,
      // `--tools` pour Monitor : sans lui, le CLI du banc ne le met pas dans sa liste d'outils.
      outils: outil && `Bash,${outil}`,
      gitBash: Boolean(outil),
      appels: (offerts) => {
        // Sur Windows l'outil shell du CLI s'appelle `PowerShell`, ailleurs `Bash` : on prend celui offert.
        const name = outil ?? offerts.find((n) => n === 'Bash' || n === 'PowerShell')
        // « npm » dans le texte : le vrai garde npm va jusqu'à l'analyse de la commande au lieu
        // de sortir dès son premier filtre (`/\bnpm/`). Elle reste anodine : `echo`, pas npm.
        const input = { command: `echo npm x > ${temoin}`, description: 'témoin du banc', ...(outil ? { timeout_ms: 20_000 } : {}) }
        return name ? [{ name, input }] : []
      }
    })
    return { temoinCree: existsSync(join(dir, 'temoin.txt')), resultat: resultats[0], sortie }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('reglagesCliAutowin — garde Bash/Edit/Write en échec fermé', () => {
  it('le hook de garde du groupe terminal/édition porte onFailure: "block"', () => {
    const groupe = (reglagesCliAutowin('G.mjs') as { hooks: { PreToolUse: { matcher: string; hooks: Record<string, unknown>[] }[] } })
      .hooks.PreToolUse[0]
    expect(groupe.matcher.split('|')).toEqual(expect.arrayContaining(['Bash', 'PowerShell', 'Edit', 'Write']))
    expect(groupe.hooks[0]).toMatchObject({ type: 'command', command: 'node "G.mjs"', onFailure: 'block' })
  })

  it('le garde npm du même groupe porte aussi onFailure: "block"', () => {
    const groupe = (reglagesCliAutowin('G.mjs', 'D:\\depot\\scripts\\garde-npm-modules.mjs') as {
      hooks: { PreToolUse: { hooks: Record<string, unknown>[] }[] }
    }).hooks.PreToolUse[0]
    expect(groupe.hooks[1]).toMatchObject({
      type: 'command',
      command: 'node "D:/depot/scripts/garde-npm-modules.mjs"',
      onFailure: 'block'
    })
  })

  it('le garde npm d’un lancement est une COPIE dans son dossier de réglages, pas le fichier du dépôt', async () => {
    const reglages = mkdtempSync(join(tmpdir(), 'autowin-os-settings-'))
    try {
      const mod = resolve(__dirname, '..', '..', '..', 'mods', 'autowin')
      const copie = await gardeNpmDuLancement(reglages, mod)
      expect(copie).toBe(join(reglages, 'garde-npm-modules.mjs'))
      expect(readFileSync(copie!, 'utf8')).toBe(readFileSync(VRAI_GARDE_NPM, 'utf8'))
      // Pas de mod, ou pas de script dans le dépôt : aucun garde npm, comme avant.
      expect(await gardeNpmDuLancement(reglages, undefined)).toBeUndefined()
      expect(await gardeNpmDuLancement(reglages, join(reglages, 'pas-de-depot', 'mods', 'autowin'))).toBeUndefined()
    } finally {
      rmSync(reglages, { recursive: true, force: true })
    }
  })

  it('`send` passe par gardeNpmDuLancement avec le dossier de réglages du lancement', () => {
    const claude = lireLeCode('src/main/providers/claude.ts')
    const garde = appelUnique(claude, 'gardeNpmDuLancement')
    expect(garde.arguments!.map((a) => a.getText())).toEqual(['settingsDir', 'modAutowin'])
    // Attendue, et remise à la place de la garde npm.
    expect(ts.isAwaitExpression(garde.parent)).toBe(true)
    expect(appelUnique(claude, 'reglagesCliAutowin').arguments![1]).toBe(garde.parent)
  })
})

describe.skipIf(!CLI_AVEC_ONFAILURE)(`vrai CLI ${VERSION?.[0] ?? '(introuvable ou < 2.1.295)'} — garde qui plante`, () => {
  it('LE CAS MESURÉ : un script de garde qui lève une exception BLOQUE la commande de l’agent', async () => {
    const t = await tourAvecGarde("throw new Error('garde en panne')\n")
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.temoinCree).toBe(false)
    expect(t.resultat!.is_error).toBe(true)
    expect(String(t.resultat!.content)).toMatch(/blocking because onFailure is "block"/)
  }, 60_000)

  it('MONITOR lance une commande : une garde qui plante la BLOQUE aussi (conv-1370, lot 5)', async () => {
    const t = await tourAvecGarde("throw new Error('garde en panne')\n", undefined, 'Monitor')
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.temoinCree).toBe(false)
    expect(t.resultat!.is_error).toBe(true)
    expect(String(t.resultat!.content)).toMatch(/blocking because onFailure is "block"/)
  }, 60_000)

  it('MONITOR : un garde npm qui plante la bloque, comme pour Bash', async () => {
    const t = await tourAvecGarde(scriptHookGardes(refusReglageProd), "throw new Error('garde npm en panne')\n", 'Monitor')
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.temoinCree).toBe(false)
    expect(String(t.resultat!.content)).toMatch(/garde-npm-modules\.mjs/)
  }, 60_000)

  it('témoin Monitor : la VRAIE garde, saine, laisse passer la commande', async () => {
    const t = await tourAvecGarde(scriptHookGardes(refusReglageProd), undefined, 'Monitor')
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.resultat!.is_error, String(t.resultat!.content)).not.toBe(true)
    expect(t.temoinCree).toBe(true)
  }, 60_000)

  it('témoin : la VRAIE garde, saine, laisse passer une commande anodine', async () => {
    const t = await tourAvecGarde(scriptHookGardes(refusReglageProd))
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.resultat!.is_error, String(t.resultat!.content)).not.toBe(true)
    expect(t.temoinCree).toBe(true)
  }, 60_000)

  it('un GARDE NPM qui plante bloque la commande, même quand la garde principale la laisse passer', async () => {
    const t = await tourAvecGarde(scriptHookGardes(refusReglageProd), "throw new Error('garde npm en panne')\n")
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.temoinCree).toBe(false)
    expect(t.resultat!.is_error).toBe(true)
    const message = String(t.resultat!.content)
    expect(message).toMatch(/blocking because onFailure is "block"/)
    // C'est bien le garde npm qui a refusé, pas la garde principale (le CLI cite la commande du hook).
    expect(message).toMatch(/garde-npm-modules\.mjs/)
  }, 60_000)

  it('un garde npm CASSÉ dans le dépôt APRÈS le lancement ne bloque pas l’agent déjà lancé', async () => {
    let choisi: string | undefined
    const t = await tourAvecGarde(scriptHookGardes(refusReglageProd), async (dossierReglages) => {
      // Faux dépôt (`mods/autowin` + `scripts/garde-npm-modules.mjs`, copie SAINE du vrai garde),
      // logé dans le dossier du banc : nettoyé avec lui.
      const depot = join(dossierReglages, 'depot')
      const mod = join(depot, 'mods', 'autowin')
      mkdirSync(mod, { recursive: true })
      mkdirSync(join(depot, 'scripts'))
      const source = join(depot, 'scripts', 'garde-npm-modules.mjs')
      writeFileSync(source, readFileSync(VRAI_GARDE_NPM, 'utf8'), 'utf8')
      // Le CODE DE PRODUCTION choisit le garde npm du lancement…
      choisi = await gardeNpmDuLancement(dossierReglages, mod)
      // …puis quelqu'un modifie le dépôt pendant que l'agent tourne : erreur de syntaxe.
      writeFileSync(source, 'export const garde = (\n', 'utf8')
      return choisi
    })
    // Un lancement SANS garde npm passerait aussi : ce ne serait pas la preuve cherchée.
    expect(choisi, 'aucun garde npm branché').toBeDefined()
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.resultat!.is_error, String(t.resultat!.content)).not.toBe(true)
    expect(t.temoinCree).toBe(true)
  }, 60_000)

  it('témoin : le VRAI garde npm du dépôt, sain, laisse passer une commande anodine', async () => {
    const vrai = gardeNpmDuDepot(resolve(__dirname, '..', '..', '..', 'mods', 'autowin'))
    expect(vrai, 'scripts/garde-npm-modules.mjs introuvable à côté de mods/autowin').toBeDefined()
    const t = await tourAvecGarde(scriptHookGardes(refusReglageProd), { chemin: vrai! })
    expect(t.resultat, t.sortie.slice(-2000)).toBeDefined()
    expect(t.resultat!.is_error, String(t.resultat!.content)).not.toBe(true)
    expect(t.temoinCree).toBe(true)
  }, 60_000)
})

/**
 * PACKAGE.JSON CASSÉ DANS LE DOSSIER DE L'AGENT. Le filet Electron voyage dans NODE_OPTIONS, donc
 * jusqu'aux gardes : chargé par `--require`, Node lisait le package.json du dossier courant avant tout
 * script, et un fichier vide faisait planter chaque garde — donc refuser chaque outil, réparation comprise.
 * Entrée qui rougit si la correction est fausse : `Write` de package.json quand il est vide.
 */
describe.skipIf(!CLI_AVEC_ONFAILURE)('vrai CLI — package.json illisible dans le dossier de travail', () => {
  const filet = envFiletElectronAgent(resolve(__dirname, '..', '..', '..', 'mods', 'autowin'), {})

  it.each([
    ['vide', ''],
    ['coupé', '{ "name": "x",']
  ])('%s : l’agent le répare, et une commande interdite reste refusée', async (_, casse) => {
    expect(filet.NODE_OPTIONS, 'filet Electron non posé').toBeDefined()
    const dir = mkdtempSync(join(tmpdir(), 'autowin-os-settings-'))
    try {
      const cwd = join(dir, 'projet')
      mkdirSync(cwd)
      const paquet = join(cwd, 'package.json')
      writeFileSync(paquet, casse, 'utf8')
      const garde = join(dir, 'garde.mjs')
      writeFileSync(garde, scriptHookGardes(refusReglageProd), 'utf8')
      const settings = join(dir, 'settings.json')
      writeFileSync(settings, JSON.stringify(reglagesCliAutowin(garde)), 'utf8')
      const { resultats, sortie } = await jouerLeVraiCli({
        dir,
        settings,
        cwd,
        gitBash: true,
        envEnPlus: filet,
        appels: () => [
          { name: 'Bash', input: { command: 'git reset --hard', description: 'interdite' } },
          { name: 'Read', input: { file_path: paquet } },
          { name: 'Write', input: { file_path: paquet, content: '{}' } }
        ]
      })
      expect(resultats, sortie.slice(-2000)).toHaveLength(3)
      // Refusée par la RÈGLE, pas par une garde en panne.
      expect(resultats[0].is_error).toBe(true)
      expect(String(resultats[0].content)).not.toMatch(/Invalid package config|onFailure/)
      expect(String(resultats[0].content)).toMatch(/reset --hard/)
      expect(resultats[2].is_error, JSON.stringify(resultats[2].content)).not.toBe(true)
      expect(readFileSync(paquet, 'utf8')).toBe('{}')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
