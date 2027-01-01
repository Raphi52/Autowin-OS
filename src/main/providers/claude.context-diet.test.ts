import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { lancerClaude, lancerPar, optionsDe, outilsDe } from './claude-lance.test-helpers'
import { argumentsModsAutowin, definirDossierModsAutowin, dossierDuTourDeChat } from './claude'

vi.mock('node:child_process', async (original) =>
  (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
)

/**
 * REGIME DE CONTEXTE du spawn CLI — ce qu'on refuse de payer a chaque appel.
 *
 * Mesures du 2026-07-28 sur les journaux reels : 34 outils DECLARES alors que 3 seulement etaient
 * autorises en read-only, et 45 slash-commands + 18 skills chargees par le CLI malgre
 * `--setting-sources ''`. Rien de tout cela n'est utilise : Autowin pilote par prompt.
 *
 * La semantique vient de la doc du CLI, verifiee et non supposee :
 *   --tools        « the list of available tools from the built-in set » → restreint ce qui est CHARGE
 *   --allowedTools « tool names to allow »                              → restreint l'USAGE
 * Les deux sont necessaires : `--allowedTools` seul laissait les 34 definitions dans le prompt.
 */
const CHEMINS = Object.keys(lancerPar) as Array<keyof typeof lancerPar>

afterEach(() => definirDossierModsAutowin(undefined))

describe('spawn CLI — regime de contexte', () => {
  it.each(CHEMINS)('« %s » : les outils CHARGES sont exactement les autorises', async (chemin) => {
    /**
     * Sinon on autorise un outil non charge (ou l'inverse). `--tools` recoit la liste a VIRGULES,
     * `--allowedTools` la MEME liste en arguments SEPARES : mesure en A/B sur le CLI reel, avec
     * `--allowedTools WebFetch,WebSearch` une recuperation de page PEND jusqu'au delai maximum.
     */
    const { charges, autorises } = outilsDe((await lancerPar[chemin]()).args)
    expect(charges).not.toEqual([])
    expect([...autorises].sort()).toEqual([...charges].sort())
  })

  it('Monitor et TaskStop se paient au tour de chat, pas aux tours de run', async () => {
    // Mesure sur le CLI 2.1.314 le 2026-10-31 : +3 211 jetons par appel (13 827 -> 17 038). Sur 35
    // journaux de run en 3 jours : aucun `sleep` refuse, aucune tache de fond restee ouverte. Le jour
    // ou un run en aura besoin, ce test rouge rappellera ce cout : on ne le charge pas par symetrie.
    // Sans dossier de travail, le tour n'a pas de shell : ni l'un ni l'autre n'y a sa place.
    for (const chemin of CHEMINS) {
      const { charges } = outilsDe((await lancerPar[chemin]()).args)
      const attendus = chemin === 'tour de chat' ? ['Monitor', 'TaskStop'] : []
      expect(
        charges.filter((nom) => nom === 'Monitor' || nom === 'TaskStop'),
        chemin
      ).toEqual(attendus)
    }
    const { charges } = outilsDe((await lancerPar['exécuteur en lecture seule']()).args)
    expect(charges).toEqual(['Read', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch'])
  })

  it.each(CHEMINS)('« %s » : ni skills du CLI, ni reglages du poste, ni --bare', async (chemin) => {
    const { args } = await lancerPar[chemin]()
    // Slash-commands et skills du CLI : jamais utilisees ici, payees a chaque appel sans ce drapeau.
    expect(args).toContain('--disable-slash-commands')
    // La VALEUR, pas seulement le drapeau : `user` ou `project` ramenerait le CLAUDE.md de
    // l'utilisateur dans CHAQUE appel. Verifie le 2026-08-04 par A/B sur le CLI reel : sans le drapeau
    // il recite les regles du CLAUDE.md global, avec `--setting-sources ''` il n'en a aucune.
    expect(optionsDe(args, '--setting-sources')).toEqual([''])
    // La doc de `--bare` : « Anthropic auth is strictly ANTHROPIC_API_KEY … OAuth and keychain are
    // never read ». Autowin passe par le CLI justement pour utiliser l'abonnement.
    expect(args).not.toContain('--bare')
  })

  it.each(CHEMINS)('« %s » charge les mods d’Autowin', async (chemin) => {
    // Un mod complet, ailleurs que celui du depot : sinon le mod trouve en remontant depuis le code
    // suffirait a rendre ce test vert, sans le dossier fixe au demarrage.
    const mod = mkdtempSync(join(tmpdir(), 'autowin-mod-'))
    try {
      mkdirSync(join(mod, '.claude-plugin'))
      writeFileSync(join(mod, '.claude-plugin', 'plugin.json'), '{}')
      definirDossierModsAutowin(mod)
      expect(optionsDe((await lancerPar[chemin]()).args, '--plugin-dir')).toContain(mod)
    } finally {
      supprimerArbre(mod)
    }
  })

  it('le dossier du depot est un mod complet ; non fixe ou absent, aucun argument', () => {
    const dossier = join(__dirname, '..', '..', '..', 'mods', 'autowin')
    expect(argumentsModsAutowin(dossier)).toEqual(['--plugin-dir', dossier])
    expect(argumentsModsAutowin(undefined)).toEqual([])
    expect(argumentsModsAutowin('Z:/nulle-part', () => false)).toEqual([])
  })

  it.each([
    ['court', 'consigne', '--system-prompt'],
    ['trop long pour la ligne de commande', 'x'.repeat(4_001), '--system-prompt-file']
  ])('REMPLACE le system prompt %s, ne s’y ajoute jamais', async (_cas, system, drapeau) => {
    const { args } = await lancerClaude({ system })
    expect(args.filter((arg) => arg.includes('system-prompt'))).toEqual([drapeau])
  })

  it('ramene la memoire auto au PROJET COURANT (et non celle d’un autre projet)', async () => {
    // Mesure du 2026-07-28 : le settings.json de l'utilisateur pointait autoMemoryDirectory sur la
    // memoire d'un autre projet (552 Ko), chargee a chaque appel. Cout mesure : 10 272 tokens contre
    // 1 072 sans. La valeur VIDE reinitialise au dossier du projet courant.
    const { fichiers } = await lancerPar['tour de chat']()
    expect(JSON.parse(fichiers['settings.json']!).autoMemoryDirectory).toBe('')
  })

  it('les reglages vivent dans un dossier temporaire dedie, retire a la fin de l’appel', async () => {
    let presentAuLancement = false
    const { dossierReglages } = await lancerClaude(
      { workspaceCwd: __dirname },
      { auLancement: (l) => (presentAuLancement = existsSync(l.dossierReglages!)) }
    )
    // Jamais le settings.json de l'utilisateur : son kit ne se modifie pas.
    expect(dossierReglages!.startsWith(join(tmpdir(), 'autowin-os-settings-'))).toBe(true)
    expect(dossierReglages!.startsWith(join(homedir(), '.claude'))).toBe(false)
    expect(presentAuLancement).toBe(true)
    expect(existsSync(dossierReglages!)).toBe(false)
  })

  it('donne le PLEIN OUTILLAGE au tour de chat (il n’est ni aveugle ni manchot)', async () => {
    // Avant le 2026-08-26, une correction d'une ligne exigeait une orchestration, qui repond depuis
    // une copie isolee, donc a cote du depot que l'utilisateur regarde.
    const { args, cwd } = await lancerPar['tour de chat']()
    expect(optionsDe(args, '--add-dir')).toContain(__dirname)
    expect(cwd).toBe(__dirname)
    expect(outilsDe(args).autorises).toEqual(
      expect.arrayContaining(['Read', 'Grep', 'Glob', 'Bash', 'Write', 'Edit'])
    )
  })

  it('ouvre le shell du chat en ENTIER, et garde le fond autonome ferme', async () => {
    // Bash NU, une fois, sans perimetre par prefixe. Le vrai risque : que l'ouverture ait emporte le
    // fond autonome avec elle.
    const chat = outilsDe((await lancerPar['tour de chat']()).args).autorises
    expect(chat.filter((nom) => nom.startsWith('Bash'))).toEqual(['Bash'])
    const { charges, autorises } = outilsDe((await lancerPar['fond autonome']()).args)
    for (const interdit of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
      expect([...charges, ...autorises]).not.toContain(interdit)
  })

  it('sans dossier resolu, n’en devine aucun — mais garde le WEB', async () => {
    const nu = await lancerPar['sans dossier']()
    expect(optionsDe(nu.args, '--add-dir')).toEqual([])
    expect(nu.cwd).toBeUndefined()
    expect(outilsDe(nu.args).charges).toEqual(['WebFetch', 'WebSearch'])
    // `Read` seulement quand une piece jointe existe : son dossier temporaire, et lui seul.
    const joint = await lancerPar['sans dossier, avec pièce jointe']()
    expect(optionsDe(joint.args, '--add-dir')).toHaveLength(1)
    expect(joint.cwd).toBeUndefined()
    expect(outilsDe(joint.args).charges).toEqual(['Read', 'WebFetch', 'WebSearch'])
    // Un dossier annonce mais absent du disque compte comme aucun dossier.
    const absent = await lancerClaude({ workspaceCwd: 'Z:/dossier/absent' })
    expect(absent.cwd).toBeUndefined()
    expect(dossierDuTourDeChat({ workspaceCwd: 'Z:/dossier/absent' })).toBeUndefined()
    expect(dossierDuTourDeChat({ workspaceCwd: __dirname })).toBe(__dirname)
  })
})

describe('mod propre au run', () => {
  it('ajoute <copie>/.autowin/mod-run seulement pour une copie isolée qui porte plugin.json', async () => {
    const { argumentsModDuRun } = await import('./claude')
    const { join } = await import('node:path')
    const oui = () => true
    const dossier = join('D:/copie', '.autowin', 'mod-run')
    expect(argumentsModDuRun({ cwd: 'D:/copie', causallyIsolated: true }, oui)).toEqual([
      '--plugin-dir',
      dossier
    ])
    expect(argumentsModDuRun({ cwd: 'D:/copie', causallyIsolated: false }, oui)).toEqual([])
    expect(argumentsModDuRun({ cwd: 'D:/copie', causallyIsolated: true }, () => false)).toEqual([])
    expect(argumentsModDuRun(undefined, oui)).toEqual([])
  })

  it('est passé au CLI quand le run en porte un, jamais hors d’une copie isolée', async () => {
    const copie = mkdtempSync(join(tmpdir(), 'autowin-copie-'))
    const mod = join(copie, '.autowin', 'mod-run')
    try {
      mkdirSync(join(mod, '.claude-plugin'), { recursive: true })
      writeFileSync(join(mod, '.claude-plugin', 'plugin.json'), '{}')
      const mods = async (causallyIsolated: boolean): Promise<string[]> => {
        const execution = { cwd: copie, sandbox: 'read-only' as const, causallyIsolated }
        return optionsDe((await lancerClaude({ execution })).args, '--plugin-dir')
      }
      expect(await mods(true)).toContain(mod)
      expect(await mods(false)).not.toContain(mod)
    } finally {
      supprimerArbre(copie)
    }
  })
})
