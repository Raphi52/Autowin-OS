import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAUTS,
  DEPOT,
  GROS_JSON,
  MODELES,
  EFFORT,
  choisirDefauts,
  choisirJoueurs,
  choisirModeles,
  environnementPropre,
  prompt,
  remplacerExact,
  testDuJuge,
  testsVoisins
} from './banc-modeles-petits-defauts.mjs'

describe('banc-modeles-petits-defauts (conv-1097)', () => {
  it("retire de l'environnement d'un essai la session qui lance le banc, garde la connexion", () => {
    const env = environnementPropre({
      PATH: 'x',
      CLAUDE_EFFORT: 'low',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 's',
      CLAUDE_CONFIG_DIR: 'C:/cfg',
      AUTOWIN_APP_DATA_ROOT: 'D:/donnees'
    })
    // CLAUDE_EFFORT écraserait --effort ; AUTOWIN_* ferait écrire les tests dans les vraies données.
    expect(env).toEqual({ PATH: 'x', CLAUDE_CONFIG_DIR: 'C:/cfg' })
  })

  it('prend le test voisin de chaque fichier de code touché, jamais un test comme code', () => {
    const existe = (f) => ['src/main/a.test.ts', 'src/main/gates/hooks.test.ts'].includes(f)
    expect(
      testsVoisins(
        ['src/main/a.ts', 'src/main/b.ts', 'src/main/gates/hooks.test.ts', 'README.md'],
        existe
      )
    ).toEqual(['src/main/a.test.ts'])
  })

  it('sépare les fichiers temporaires de deux essais lancés ensemble', () => {
    expect(prompt('poids')).toMatch(/temporaires vont dans \.tmp\/.*jamais dans \/tmp/)
  })

  // Sur une seule ligne, un mot trouvé dedans par `git grep` ramène le fichier entier à l'agent.
  it('les gros JSON du dépôt tiennent sur plusieurs lignes', () => {
    for (const f of GROS_JSON) {
      const lignes = readFileSync(path.join(DEPOT, f), 'utf8').split('\n')
      expect(Math.max(...lignes.map((l) => l.length)), f).toBeLessThan(20_000)
    }
  })

  it('donne au modèle le fichier et le symptôme, jamais le correctif ni le nom du test caché', () => {
    expect(prompt('poids')).toContain('src/main/chat-session-poids.ts')
    expect(prompt('poids')).not.toContain('chat-usage')
    expect(prompt('animation')).not.toContain('ANIMATION_DECLAREE')
    expect(prompt('secret')).toContain('src/main/activity/trace-redact.ts')
    expect(prompt('secret')).not.toContain('EMAIL_CREDENTIAL')
    expect(prompt('veille')).toContain('src/main/veille/passe.ts')
    expect(prompt('veille')).not.toContain('matchAll')
    expect(MODELES.map((m) => m.bras)).toEqual(['a', 'b', 'c'])
    expect(Object.keys(DEFAUTS)).toEqual(['poids', 'animation', 'secret', 'veille', 'catalogue'])
    expect(prompt('catalogue')).toContain('src/main/prod/sql-read-catalog.ts')
    expect(prompt('catalogue')).not.toMatch(/statSync|rechargerSiModifie|mtime/)
  })

  // Élargissement à 4 défauts (conv-1097) : un défaut sans ajustement joue le test du correctif tel quel,
  // dans les DEUX modes ; un défaut qui en a un ne l'applique qu'en mode comportement.
  it('joue le test du correctif tel quel quand le défaut ne déclare aucun ajustement', () => {
    expect(testDuJuge('secret', 'texte du test', 'comportement')).toBe('texte du test')
    expect(testDuJuge('veille', 'texte du test', 'strict')).toBe('texte du test')
    expect(testDuJuge('poids', 'sans motif', 'strict')).toBe('sans motif')
    expect(() => testDuJuge('poids', 'sans motif', 'comportement')).toThrow(/ajustement/)
  })

  it('restreint le banc aux modèles nommés, refuse un nom inconnu', () => {
    expect(choisirModeles('haiku,opus').map((m) => m.court)).toEqual(['haiku', 'opus'])
    expect(choisirModeles(undefined)).toBe(MODELES)
    expect(() => choisirModeles('haiku,gpt')).toThrow(/gpt/)
    expect(() => choisirModeles('')).toThrow(/liste vide/)
  })

  // Un déménagement de fichiers avait réécrit ces chemins : le banc ne démarrait plus, sans rien de rouge.
  it.each(Object.entries(DEFAUTS))(
    '%s : le test caché existe dans le commit du correctif',
    (_, d) => {
      const git = (...args) => spawnSync('git', args, { encoding: 'utf8' })
      if (git('cat-file', '-e', `${d.correctif}^{commit}`).status !== 0) return // clone partiel
      for (const f of d.oracle) {
        expect(git('cat-file', '-e', `${d.correctif}:${f}`).status).toBe(0)
        const code = f.replace('.test.', '.')
        expect(d.enonce).toContain(code)
        expect(git('cat-file', '-e', `${d.correctif}^:${code}`).status).toBe(0)
      }
    }
  )

  it('restreint le banc aux défauts nommés, refuse un nom inconnu', () => {
    expect(choisirDefauts('veille, poids')).toEqual(['veille', 'poids'])
    expect(choisirDefauts(undefined)).toEqual(Object.keys(DEFAUTS))
    expect(() => choisirDefauts('veille,absent')).toThrow(/absent/)
    expect(() => choisirDefauts('')).toThrow(/liste vide/)
  })

  it('compare des niveaux de réflexion à modèle égal, une lettre de bras par niveau', () => {
    const joueurs = choisirJoueurs(choisirModeles('opus56'), 'medium,high,xhigh')
    expect(joueurs.map((j) => [j.id, j.bras, j.effort, j.court])).toEqual([
      ['claude-opus-5-6', 'a', 'medium', 'opus56-medium'],
      ['claude-opus-5-6', 'b', 'high', 'opus56-high'],
      ['claude-opus-5-6', 'c', 'xhigh', 'opus56-xhigh']
    ])
    expect(choisirJoueurs(MODELES, undefined).map((j) => j.effort)).toEqual([
      EFFORT,
      EFFORT,
      EFFORT
    ])
    expect(() => choisirJoueurs(choisirModeles('opus56'), 'moyen')).toThrow(/moyen/)
    expect(() => choisirJoueurs(choisirModeles('opus56'), '')).toThrow(/liste vide/)
    expect(() => choisirJoueurs(MODELES, 'medium,high')).toThrow(/UN seul modèle/)
  })

  // Le juge « comportement » réécrit le test caché : s'il ne trouve plus le texte à réécrire (test du
  // correctif modifié), il doit REFUSER, jamais jouer un test non ajusté en le croyant ajusté.
  it('refuse un ajustement du juge qui ne trouve pas exactement une occurrence', () => {
    expect(remplacerExact("kind = 'chat')", "kind = 'chat')", "kind = 'chat-usage')")).toBe(
      "kind = 'chat-usage')"
    )
    expect(() => remplacerExact('rien a voir', "kind = 'chat')", 'x')).toThrow(/0 occurrence/)
    expect(() => remplacerExact('a a', 'a', 'b')).toThrow(/2 occurrence/)
    expect(() => DEFAUTS.poids.ajusterComportement('test sans le motif')).toThrow(/ajustement/)
  })
})
