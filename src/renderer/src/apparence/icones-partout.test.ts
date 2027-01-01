import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { JEUX_DESSINES, OBJETS, OBJETS_DE_LA_BARRE, TRACES } from './dessins-icones'
import { OBJET_DU_GLYPHE, OBJETS_DES_ETATS, OBJETS_DES_GESTES } from './dessins-gestes'

/**
 * TOUTES LES ICÔNES SUIVENT LE JEU CHOISI DANS L'APPARENCE. Une icône posée en dur dans un composant y
 * échapperait en silence : ce test la refuse et dit par quoi la remplacer.
 */
const RACINE = join(import.meta.dirname, '..')

/** Des dessins qui ne sont pas des icônes : courbes, liens, décor, logo. Leur raison, fichier par fichier. */
const DESSINS_ADMIS: Readonly<Record<string, string>> = {
  'App.tsx': "les deux dessins d'Autowin passés en `defaut` au menu",
  'apparence/icones.tsx': 'le rendu des jeux lui-même',
  'components/AnimationAccueilChat.tsx': "l'animation du logo",
  'components/AscenseurDuFil.tsx': 'la carte du fil',
  'components/BoutonNavigateur.tsx': "les dessins d'Autowin passés en `defaut`",
  'components/JarvisAnneau.tsx': "l'anneau animé de Jarvis",
  'components/WorkflowCanvas.tsx': 'les fils entre les étapes',
  'components/WorkflowExecutionGraph.tsx': 'les liens du graphe',
  'components/WorkflowProfilesView.tsx': 'la portée du workflow',
  'components/WorktreeView.tsx': 'les branches du graphe',
  'components/HomeView.tsx': 'la coche de la case à cocher'
}

const fichiers = readdirSync(RACINE, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
  .map((f) => join(RACINE, f))

const sansCommentaires = (code: string): string =>
  code
    .replace(/\/\*[\s\S]*?\*\//g, (bloc) => bloc.replace(/[^\n]/g, ' '))
    .replace(/(^|\s)\/\/.*$/gm, '$1')

const symboles = Object.keys(OBJET_DU_GLYPHE)
  .filter((g) => !['!', '?', 'Ⅱ'].includes(g))
  .map((g) => (g === '+' ? '\\+' : g))
// « + {n} autres » compte, il n'ajoute rien : ce « + »-là reste du texte.
const SYMBOLE_SEUL = new RegExp(
  `(?:^\\s*|>)(?:${symboles.join('|')})\\uFE0F?(?:\\s*$|</|\\s+\\{)`,
  'u'
)

describe("toutes les icônes suivent le jeu de l'apparence", () => {
  it('aucun dessin en dur hors de Icone ou IconeGeste', () => {
    const fautes: string[] = []
    for (const fichier of fichiers) {
      const nom = relative(RACINE, fichier).replaceAll('\\', '/')
      if (nom in DESSINS_ADMIS) continue
      const code = sansCommentaires(readFileSync(fichier, 'utf8'))
      for (const trouve of code.matchAll(/<svg\b/g)) {
        const avant = code.slice(0, trouve.index)
        const ouverts = avant.split('<IconeGeste').length - avant.split('</IconeGeste>').length
        if (ouverts <= 0) fautes.push(`${nom}:${avant.split('\n').length}`)
      }
    }
    expect(fautes, 'enrobe ce <svg> dans <IconeGeste nom="…"> (apparence/icones.tsx)').toEqual([])
  })

  it('aucun symbole affiché hors de Glyphe', () => {
    const fautes: string[] = []
    for (const fichier of fichiers) {
      const lignes = sansCommentaires(readFileSync(fichier, 'utf8')).split('\n')
      lignes.forEach((ligne, i) => {
        if (SYMBOLE_SEUL.test(ligne.replace(/<Glyphe>.*?<\/Glyphe>|\+ \{/gu, '')))
          fautes.push(`${relative(RACINE, fichier).replaceAll('\\', '/')}:${i + 1} ${ligne.trim()}`)
      })
    }
    expect(fautes, 'écris <Glyphe>×</Glyphe> (apparence/icones.tsx)').toEqual([])
  })

  it('aucun texte traduit commençant ou finissant par un symbole hors de Glyphe', () => {
    const signe = `(?:${symboles.join('|')})\\uFE0F?`
    const AVEC_SYMBOLE = new RegExp(`^${signe}\\s(?!\\{)|\\s${signe}$`, 'u')
    const cles = new Set<string>()
    for (const f of readdirSync(join(RACINE, 'textes-ecrans'))) {
      if (!f.endsWith('.ts') || f.includes('.test.')) continue
      const code = readFileSync(join(RACINE, 'textes-ecrans', f), 'utf8')
      for (const [, cle, texte] of code.matchAll(/^\s*'([\w.]+)':\s*'([^'\n]*)'/gm))
        if (AVEC_SYMBOLE.test(texte)) cles.add(cle)
    }
    expect(cles.size).toBeGreaterThan(10)
    const fautes: string[] = []
    for (const fichier of fichiers) {
      const code = sansCommentaires(readFileSync(fichier, 'utf8'))
      // Seul le texte affiché directement compte : `{t('clé')}` posé comme enfant d'un élément.
      for (const trouve of code.matchAll(/>\s*\{([^{}]*'[\w.]+'[^{}]*)\}\s*</g)) {
        const affiche = [...trouve[1].matchAll(/'([\w.]+)'/g)].some(([, cle]) => cles.has(cle))
        if (affiche && !code.slice(0, trouve.index + 1).endsWith('<Glyphe>'))
          fautes.push(`${relative(RACINE, fichier).replaceAll('\\', '/')} ${trouve[1].trim()}`)
      }
    }
    expect(fautes, "écris <Glyphe>{t('…')}</Glyphe> (apparence/icones.tsx)").toEqual([])
  })

  it('chaque objet a son tracé, sa case et sa planche dans tous les jeux', () => {
    const planches = {
      '': [OBJETS, 20],
      '-barre': [OBJETS_DE_LA_BARRE, 16],
      '-gestes': [OBJETS_DES_GESTES, 30],
      '-etats': [OBJETS_DES_ETATS, 30]
    } as const
    const presentes = readdirSync(join(RACINE, 'assets/apparence/icones'))
    for (const [suffixe, [objets, cases]] of Object.entries(planches)) {
      expect(objets.length).toBeLessThanOrEqual(cases)
      for (const objet of objets) expect(TRACES[objet].length, objet).toBeGreaterThan(0)
      for (const jeu of JEUX_DESSINES) expect(presentes).toContain(`${jeu}${suffixe}.webp`)
    }
    for (const [nom] of Object.values(OBJET_DU_GLYPHE)) expect(TRACES).toHaveProperty([nom])
  })
})
