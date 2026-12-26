import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { VOISINS_MAX, envoiAllegeDeclare, estSensible, testsPropres } from './envoi-allege'

function depot(fichiers: Record<string, string>): string {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-envoi-allege-'))
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    mkdirSync(dirname(join(racine, chemin)), { recursive: true })
    writeFileSync(join(racine, chemin), contenu)
  }
  return racine
}

describe('envoiAllegeDeclare', () => {
  const illisibles: [string, Record<string, string>][] = [
    ['sans package.json', {}],
    ['sans la clé', { 'package.json': '{}' }],
    ['clé mal écrite', { 'package.json': '{"autowin":{"envoiAllege":{"sensibles":[1]}}}' }],
    ['json illisible', { 'package.json': '{' }]
  ]
  it.each(illisibles)('%s : portée large', (_cas, fichiers) => {
    expect(envoiAllegeDeclare(depot(fichiers))).toBeUndefined()
  })

  it('ce dépôt le déclare, et chaque entrée sensible désigne un vrai chemin', () => {
    const declare = envoiAllegeDeclare(process.cwd())
    expect(declare?.sensibles.length).toBeGreaterThan(0)
    // Un fichier renommé sortirait en silence de la liste : la protection tomberait avec lui.
    expect(declare?.sensibles.filter((s) => !existsSync(join(process.cwd(), s)))).toEqual([])
  })

  it.each([
    'src/main/git/git-update.ts',
    'src/main/verify/envoi-allege.ts',
    'src/main/chat/chat-turn-publication.ts',
    'src/main/commands/verification-avant-publication.ts',
    'src/main/store/conversations-disk.ts',
    'src/main/app/coffre-cles.ts',
    'src/main/gardes/autorisation-commande.ts',
    '.githooks/pre-push'
  ])('%s garde la portée large', (fichier) => {
    expect(existsSync(join(process.cwd(), fichier))).toBe(true)
    expect(estSensible(fichier, envoiAllegeDeclare(process.cwd())!)).toBe(true)
  })

  it('un écran ordinaire ne l’est pas', () => {
    const declare = envoiAllegeDeclare(process.cwd())!
    expect(estSensible('src/renderer/src/components/ObservatoryView.tsx', declare)).toBe(false)
  })
})

describe('testsPropres', () => {
  const repo = depot({
    'src/vue.tsx': '',
    'src/vue.css': '',
    'src/vue.test.tsx': '',
    'src/vue.style.test.ts': '',
    'src/vueAutre.test.ts': '',
    'src/seul.ts': ''
  })
  const personne = async (): Promise<string[]> => []

  it('rend les voisins de même nom, jamais ceux d’un nom qui commence pareil', async () => {
    const attendus = ['src/vue.style.test.ts', 'src/vue.test.tsx']
    expect([...(await testsPropres(repo, 'src/vue.tsx', personne))!].sort()).toEqual(attendus)
    expect([...(await testsPropres(repo, 'src\\vue.css', personne))!].sort()).toEqual(attendus)
  })

  it('un test touché se rejoue lui-même ; supprimé, il ne se rejoue pas', async () => {
    expect(await testsPropres(repo, 'src/vue.test.tsx', personne)).toEqual(['src/vue.test.tsx'])
    expect(await testsPropres(repo, 'src/parti.test.ts', personne)).toEqual([])
  })

  it('rend une liste vide pour un code sans test voisin, ou un dossier supprimé', async () => {
    expect(await testsPropres(repo, 'src/seul.ts', personne)).toEqual([])
    expect(await testsPropres(repo, 'parti/x.ts', personne)).toEqual([])
  })

  it('trop de voisins : seul le test principal se joue, les autres attendent la nuit', async () => {
    const voisins = Array.from({ length: VOISINS_MAX }, (_, i) => [`src/gros.cas-${i}.test.ts`, ''])
    const auPlafond = depot(Object.fromEntries(voisins))
    expect(await testsPropres(auPlafond, 'src/gros.ts', personne)).toHaveLength(VOISINS_MAX)
    const auDela = depot(Object.fromEntries([...voisins, ['src/gros.test.tsx', '']]))
    expect(await testsPropres(auDela, 'src/gros.ts', personne)).toEqual(['src/gros.test.tsx'])
  })

  it('un texte se juge par les tests qui le nomment ; recherche impossible = indéterminé', async () => {
    const citant = vi.fn(async () => ['a.test.ts'])
    expect(await testsPropres(repo, 'docs/AGENTS.md', citant)).toEqual(['a.test.ts'])
    expect(citant).toHaveBeenLastCalledWith('docs/AGENTS.md')
    await testsPropres(repo, 'AGENTS.md', citant)
    expect(citant).toHaveBeenLastCalledWith('AGENTS.md')
    await testsPropres(repo, 'scripts/x.ps1', citant)
    expect(citant).toHaveBeenLastCalledWith('x.ps1')
    expect(await testsPropres(repo, 'docs/AGENTS.md', async () => undefined)).toBeUndefined()
  })
})
