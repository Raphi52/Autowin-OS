import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'

/**
 * LECTURE STRUCTURÉE D'UNE FEUILLE, pour les tests de style.
 *
 * Un test qui cherche `.x { … prop: valeur` au mot près dans le fichier rougit quand la règle est
 * découpée en deux, commentée ou remise en forme, sans que l'écran change ; et il reste vert quand une
 * règle plus bas annule l'effet. Ici la feuille est analysée, puis CHAQUE sélecteur est ramené à ce
 * qu'il pose réellement : ses blocs sont réunis, la dernière déclaration gagne (`!important` d'abord),
 * un raccourci posé plus bas efface les propriétés qu'il remet à zéro.
 *
 * Limite : un sélecteur est comparé par son écriture. Ce qu'un AUTRE sélecteur, plus précis, imposerait
 * au même élément se mesure sur un élément rendu (`getComputedStyle` avec les vraies feuilles).
 */
type Declarations = Map<string, { valeur: string; important: boolean }>
type Bloc = { contexte: string; regles: Map<string, Declarations> }

/** Raccourcis dont la pose remet à zéro les propriétés `<raccourci>-*`. */
const RACCOURCIS =
  /^(background|border|border-(top|right|bottom|left|color|style|width|image)|padding|margin|font|mask|animation|transition|outline|inset|overflow)$/
/** Même préfixe, mais le raccourci n'y touche pas. */
const HORS_RACCOURCI =
  /^(border-(radius|collapse|spacing)|overflow-(wrap|clip-margin|anchor)|outline-offset|background-blend-mode)$/

/** Blancs réduits, `(` et `)` sans blanc intérieur ; le contenu des chaînes n'est pas touché. */
function normaliser(texte: string): string {
  return texte
    .split(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/)
    .map((morceau, i) =>
      i % 2
        ? morceau
        : morceau
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/\s+/g, ' ')
            .replace(/\( /g, '(')
            .replace(/ \)/g, ')')
            .replace(/ ?, ?/g, ', ')
    )
    .join('')
    .trim()
}

/** Un sélecteur sous une forme unique : blancs, combinateurs et guillemets. */
export function normaliserSelecteur(selecteur: string): string {
  return normaliser(selecteur.replace(/"/g, "'"))
    .replace(/ ?([>+~]) ?(?!=)/g, ' $1 ')
    .replace(/\( /g, '(')
    .trim()
}

function poser(cible: Declarations, prop: string, valeur: string, important: boolean): void {
  if (cible.get(prop)?.important && !important) return
  if (RACCOURCIS.test(prop))
    for (const [nom, d] of cible)
      if (nom.startsWith(`${prop}-`) && !HORS_RACCOURCI.test(nom) && (important || !d.important))
        cible.delete(nom)
  cible.set(prop, { valeur, important })
}

/** Propriétés dans l'ordre alphabétique : leur ordre d'écriture, une fois la règle résolue, ne change rien. */
function ecrire(declarations: Declarations | undefined, retrait = ''): string {
  return [...(declarations ?? [])]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([p, d]) => `${retrait}  ${p}: ${d.valeur}${d.important ? ' !important' : ''};`)
    .join('\n')
}

export class FeuilleResolue {
  readonly #blocs = new Map<string, Bloc>()

  constructor(css: string) {
    postcss.parse(css).walk((noeud) => {
      if (noeud.type !== 'rule' && noeud.type !== 'atrule') return
      const portes: string[] = []
      for (let p = noeud.parent; p && p.type === 'atrule'; p = p.parent as typeof p) {
        const at = p as postcss.AtRule
        portes.unshift(`@${at.name} ${normaliser(at.params)}`.trim())
      }
      // `@property` et `@font-face` portent des déclarations sans sélecteur.
      if (noeud.type === 'atrule' && !noeud.nodes?.some((n) => n.type === 'decl')) return
      const noms =
        noeud.type === 'rule'
          ? noeud.selectors.map(normaliserSelecteur)
          : [`@${noeud.name} ${normaliser(noeud.params)}`.trim()]
      const contexte = portes.join(' ')
      let bloc = this.#blocs.get(contexte)
      if (!bloc) this.#blocs.set(contexte, (bloc = { contexte, regles: new Map() }))
      for (const nom of noms) {
        let cible = bloc.regles.get(nom)
        if (!cible) bloc.regles.set(nom, (cible = new Map()))
        for (const d of noeud.nodes ?? [])
          if (d.type === 'decl')
            poser(
              cible,
              d.prop.startsWith('--') ? d.prop : d.prop.toLowerCase(),
              normaliser(d.value),
              Boolean(d.important)
            )
      }
    })
  }

  /** Ce que pose EXACTEMENT ce sélecteur : une ligne `prop: valeur;` par propriété, '' s'il est absent. */
  regle(selecteur: string, contexte = ''): string {
    return ecrire(this.#regles(selecteur, contexte))
  }

  /** La valeur en vigueur d'une propriété, `!important` retiré ; `undefined` si elle n'est pas posée. */
  valeur(selecteur: string, prop: string, contexte = ''): string | undefined {
    return this.#regles(selecteur, contexte)?.get(prop)?.valeur
  }

  /** Les sélecteurs de la feuille, un par un, hors images-clés ; `contexte` : `@media …` exact. */
  selecteurs(contexte?: string): string[] {
    const sortie = new Set<string>()
    for (const bloc of this.#blocs.values()) {
      if (/@(-webkit-)?keyframes/.test(bloc.contexte)) continue
      if (contexte !== undefined && normaliser(contexte) !== bloc.contexte) continue
      for (const nom of bloc.regles.keys()) sortie.add(nom)
    }
    return [...sortie]
  }

  /**
   * La feuille entière, un seul bloc par sélecteur, commentaires retirés. Pour les questions posées à
   * toute la feuille (« aucune règle ne… ») ; pour un sélecteur donné, préférer `regle`.
   */
  get texte(): string {
    return [...this.#blocs.values()]
      .map(({ contexte, regles }) => {
        const retrait = contexte ? '  ' : ''
        const corps = [...regles]
          .map(([nom, d]) => `${retrait}${nom} {\n${ecrire(d, retrait)}\n${retrait}}`)
          .join('\n')
        return contexte ? `${contexte} {\n${corps}\n}` : corps
      })
      .join('\n')
      .replace(/^/, '\n')
  }

  #regles(selecteur: string, contexte: string): Declarations | undefined {
    return this.#blocs.get(normaliser(contexte))?.regles.get(normaliserSelecteur(selecteur))
  }
}

/** Feuilles de `src/renderer/src` (chemins relatifs à ce dossier), lues dans l'ordre donné. */
export function lireFeuille(...chemins: string[]): FeuilleResolue {
  return new FeuilleResolue(
    chemins.map((c) => readFileSync(join(process.cwd(), 'src/renderer/src', c), 'utf8')).join('\n')
  )
}
