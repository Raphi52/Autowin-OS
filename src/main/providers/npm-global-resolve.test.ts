import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { findNpmGlobalFile, npmPrefixCandidates } from './npm-global-resolve'
import { CODEX_PACKAGE_ENTRY, codexExecSpec } from './codex'

/**
 * RÉSOLUTION PARTAGÉE des CLI installés par `npm -g`.
 *
 * Les trois adaptateurs connaissaient chacun UN chemin en dur sous `%APPDATA%\npm`. Hors de ce cas :
 * `spawn claude ENOENT` (repli mort, REPRODUIT le 2026-07-29) ou « Codex CLI introuvable » — l'échec
 * exact du fan-out scout observé le même jour, alors que le CLI était installé.
 *
 * `shell: true` n'est pas une option : les trois spawnent en `shell: false`, ce qui interdit d'exécuter
 * un shim `.cmd` et garantit l'absence d'injection d'arguments. On résout donc le VRAI fichier.
 */
describe('npmPrefixCandidates — ordre stable, sans doublon', () => {
  it('le dossier npm de %APPDATA% passe AVANT le PATH', () => {
    const candidates = npmPrefixCandidates({
      APPDATA: 'C:\\Users\\x\\AppData\\Roaming',
      PATH: 'C:\\windows;D:\\npm'
    })
    expect(candidates[0]).toBe(join('C:\\Users\\x\\AppData\\Roaming', 'npm'))
    expect(candidates).toContain('D:\\npm')
  })

  it('un dossier répété n’est proposé qu’une fois', () => {
    const candidates = npmPrefixCandidates({ PATH: 'D:\\npm;D:\\npm;  D:\\npm  ' })
    expect(candidates.filter((c) => c === 'D:\\npm')).toHaveLength(1)
  })

  it('guillemets nettoyés, entrées vides ignorées, `Path` accepté', () => {
    expect(npmPrefixCandidates({ PATH: '"D:\\mes outils";;' })).toEqual(['D:\\mes outils'])
    expect(npmPrefixCandidates({ Path: 'D:\\alt' })).toEqual(['D:\\alt'])
    expect(npmPrefixCandidates({})).toEqual([])
  })

  it('un APPDATA redirigé ne cache pas le préfixe npm du profil : il passe avant le PATH', () => {
    const candidates = npmPrefixCandidates({
      APPDATA: 'C:\\Users\\x\\AppData\\Local\\autowin-hdesk\\instance\\appdata',
      USERPROFILE: 'C:\\Users\\x',
      PATH: 'D:\\tools'
    })
    const profil = join('C:\\Users\\x', 'AppData', 'Roaming', 'npm')
    expect(candidates).toContain(profil)
    expect(candidates.indexOf(profil)).toBeLessThan(candidates.indexOf('D:\\tools'))
  })

  it('sur un poste ordinaire, le préfixe du profil est déjà l’APPDATA : aucun doublon', () => {
    const candidates = npmPrefixCandidates({
      APPDATA: 'C:\\Users\\x\\AppData\\Roaming',
      USERPROFILE: 'C:\\Users\\x',
      PATH: ''
    })
    expect(candidates).toEqual([join('C:\\Users\\x\\AppData\\Roaming', 'npm')])
  })

  /**
   * SÉCURITÉ — le PATH est HÉRITÉ (un CLI enfant, un script, ont pu le modifier) et le fichier élu
   * sous ces préfixes est spawné AVEC le prompt système et la conversation. Toute entrée dont le
   * contenu ne dépend pas du seul utilisateur est donc écartée avant même de regarder les fichiers.
   */
  it('une entrée NON ABSOLUE est refusée (`.`, `bin`, un %VAR% non expansé)', () => {
    expect(npmPrefixCandidates({ PATH: '.;bin;..\\outils;%NPM_HOME%\\bin' })).toEqual([])
  })

  it('une RACINE de volume est refusée (créer un fichier y est ouvert par défaut)', () => {
    expect(npmPrefixCandidates({ PATH: 'C:\\;D:\\;C:\\ok' })).toEqual(['C:\\ok'])
  })

  it('le cwd et %TEMP% (et leurs sous-dossiers) sont refusés', () => {
    const temp = 'C:\\Users\\x\\AppData\\Local\\Temp'
    expect(
      npmPrefixCandidates({ TEMP: temp, PATH: `${temp};${temp}\\npm-x;D:\\ok` })
    ).toEqual(['D:\\ok'])
    expect(npmPrefixCandidates({ PATH: `${process.cwd()};D:\\ok` })).toEqual(['D:\\ok'])
  })
})

describe('findNpmGlobalFile — le paquet est trouvé où qu’il soit installé', () => {
  const rel = join('node_modules', '@scope', 'pkg', 'bin', 'cli.js')

  it('sous le préfixe par défaut', () => {
    const target = join('C:\\AppData', 'npm', rel)
    expect(
      findNpmGlobalFile(rel, { env: { APPDATA: 'C:\\AppData' }, exists: (p) => p === target })
    ).toBe(target)
  })

  it('LE CAS RÉEL : préfixe npm ailleurs, trouvé via le PATH', () => {
    const target = join('D:\\npm-global', rel)
    expect(
      findNpmGlobalFile(rel, {
        env: { APPDATA: 'C:\\vide', PATH: 'C:\\windows;D:\\npm-global' },
        exists: (p) => p === target
      })
    ).toBe(target)
  })

  it('un exécutable posé À PLAT gagne sur le paquet, dans le MÊME dossier', () => {
    const dir = 'D:\\outils'
    const direct = join(dir, 'cli.exe')
    expect(
      findNpmGlobalFile(rel, {
        env: { PATH: dir },
        // `node_modules/` present : c'est bien un prefixe npm, l'exe a plat est legitime.
        exists: (p) => [direct, join(dir, 'node_modules'), join(dir, rel)].includes(p),
        directNames: ['cli.exe']
      })
    ).toBe(direct)
  })

  /**
   * RÉÉCRIT/AJOUTÉ (audit adverse) : élire n'importe quel exécutable posé à plat dans une entrée du
   * PATH offrait l'exécution — avec le prompt système et la conversation — à quiconque écrit dans un
   * dossier du PATH. Un exe à plat n'est légitime que dans un vrai préfixe `npm -g`, reconnaissable
   * à son `node_modules/`.
   */
  it('un exe SEUL dans un dossier sans node_modules n’est PAS élu', () => {
    const direct = 'C:\\tools\\cli.exe'
    expect(
      findNpmGlobalFile(rel, {
        env: { PATH: 'C:\\tools' },
        exists: (p) => p === direct,
        directNames: ['cli.exe']
      })
    ).toBeUndefined()
  })

  it('rien trouvé → undefined (l’appelant décide quoi dire)', () => {
    expect(findNpmGlobalFile(rel, { env: { PATH: 'D:\\rien' }, exists: () => false })).toBeUndefined()
  })

  it('un dossier ILLISIBLE n’interrompt pas la recherche', () => {
    const target = join('D:\\bon', rel)
    expect(
      findNpmGlobalFile(rel, {
        env: { PATH: 'Z:\\interdit;D:\\bon' },
        exists: (p) => {
          if (p.startsWith('Z:')) throw new Error('accès refusé')
          return p === target
        }
      })
    ).toBe(target)
  })
})

describe('codex — le fan-out scout ne doit plus échouer sur un préfixe npm différent', () => {
  const spec = (appData: string | undefined, exists: (p: string) => boolean): string[] =>
    codexExecSpec('C:\\repo', 'gpt-5.6-terra', 'read-only', undefined, appData, exists).args

  it('trouve l’entrypoint sous le préfixe par défaut (comportement historique)', () => {
    const target = join('C:\\AppData', 'npm', CODEX_PACKAGE_ENTRY)
    expect(spec('C:\\AppData', (p) => p === target)[0]).toBe(target)
  })

  it('LE CAS OBSERVÉ : %APPDATA% ne l’a pas, le PATH oui → plus d’échec', () => {
    // Le premier dossier ADMIS du PATH, pas le premier tout court : le contrôle d'avant envoi joue cette
    // suite dans une copie sous %TEMP%, dont le `node_modules\.bin` ouvre le PATH et est refusé à raison.
    const { PATH, Path, TEMP, TMP } = process.env
    const [admis] = npmPrefixCandidates({ PATH, Path, TEMP, TMP })
    const viaPath = join(admis, CODEX_PACKAGE_ENTRY)
    const args = spec('C:\\Vide', (p) => p === viaPath)
    expect(args[0]).toBe(viaPath)
  })

  it('vraiment introuvable → l’erreur DIT où on a cherché et l’échappatoire', () => {
    let message = ''
    try {
      spec('C:\\Vide', () => false)
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('Codex CLI introuvable')
    expect(message).toContain('PATH')
    expect(message).toContain('CODEX_BIN')
  })
})

/**
 * GARDES RÉELLES sur cette machine : si une de ces résolutions rend le nom nu, le spawn `shell: false`
 * échouera en ENOENT — c'est le défaut d'origine, pas une hypothèse.
 */
describe('sur CETTE machine, les CLI se résolvent en chemins réels', () => {
  it('codex : le binaire natif existe et évite le wrapper console', () => {
    if (process.platform !== 'win32' || process.env.CODEX_BIN) return
    // Codex peut legitimement ne PAS etre installe (choix assume de l'utilisateur, 2026-09-03) : ce
    // test garde la RESOLUTION, pas la presence. Absent, on exige l'erreur EXPLICITE qui nomme ou
    // l'on a cherche et l'echappatoire CODEX_BIN, jamais un nom nu qui finirait en ENOENT au spawn.
    if (!findNpmGlobalFile(CODEX_PACKAGE_ENTRY)) {
      expect(() => codexExecSpec('C:\\repo', 'gpt-5.6-terra', 'read-only')).toThrow(
        /Codex CLI introuvable/
      )
      return
    }
    // Le vrai %APPDATA% : la suite le redirige vers un dossier de test, et seul le préfixe du PATH
    // resterait, qui dépasse la limite de chemin de Windows sur un poste au Node de winget.
    const appData = join(homedir(), 'AppData', 'Roaming')
    let resolved: ReturnType<typeof codexExecSpec>
    try {
      resolved = codexExecSpec('C:\\repo', 'gpt-5.6-terra', 'read-only', appData)
    } catch (error) {
      expect(String(error)).toMatch(/trop long pour Windows/)
      return
    }
    expect(resolved.executable.toLowerCase().endsWith('codex.exe')).toBe(true)
    expect(resolved.args[0]).toBe('exec')
  })

})
