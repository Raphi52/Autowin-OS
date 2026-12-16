/**
 * UN CHEMIN CITÉ À L'UTILISATEUR EST UN CHEMIN COMPLET (2026-11-01).
 *
 * Mesuré sur ce fil : la clôture citait `film/sortie/…/autowin-os-film.mp4`, relatif à un dossier
 * que l'utilisateur ne peut pas deviner. Il a demandé « il est ou ? », puis « donne le path
 * complet », puis « kaizen ca en vrai que des full path » : deux tours perdus sur une seule ligne.
 *
 * La cause est double. `response-style.ts` ne disait que « écris-le tel quel », ce qui laisse
 * passer la forme relative qu'a l'agent en tête ; et aucune garde de fin de tour ne regardait les
 * chemins. Le défaut se lit sur le texte, donc il se contrôle (`agent-pilot/correction-de-forme.ts`).
 *
 * Ce contrôle relançait le modèle à chaque fois : 422 relances en 30 jours, 30 s chacune, la moitié de
 * toutes les relances du chat. Un chemin qui existe sous le dossier du tour est donc complété sur
 * place ; seul un chemin introuvable repart au modèle.
 *
 * Le filtre préfère rater un chemin plutôt que d'en inventer un : une relance à tort coûte un appel
 * au modèle, un chemin raté ne coûte que l'état d'avant. D'où l'extension exigée (un dossier nu ne
 * se distingue pas d'une branche : la consigne du style s'en charge), les commandes laissées de
 * côté et les blocs de code ignorés.
 */

import { stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Au-delà, la consigne s'allonge pour rien : le modèle a compris dès le premier exemple. */
const CHEMINS_NOMMES_MAX = 8

const SEPARATEUR = String.raw`[\\/]`
const CAR = String.raw`\p{L}\p{N}_.-`

/** `film/a.mp4`, `src\main\a.ts`, `.autowin-tmp/x/a.png` : au moins un séparateur et une extension. */
const CHEMIN_RELATIF = new RegExp(
  String.raw`(?<![${CAR}:/\\~%$@#&=+])` +
    String.raw`((?:[${CAR}]+${SEPARATEUR})+[${CAR}]*\.[A-Za-z][A-Za-z0-9_-]{0,11})` +
    String.raw`(?![\p{L}\p{N}_/\\-])`,
  'gu'
)

/** Premier segment qui se lit comme un nom de domaine (`dev.azure.com`), ou `Vue.js/React.js`. */
const DOMAINE = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u

const URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s)>\]]+/giu

/** Une ligne de code avec une espace est une commande, pas une adresse à copier. */
const COMMANDE_EN_LIGNE = /`[^`\n]*\s[^`\n]*`/gu

/**
 * Chemin Windows complet, espaces comprises (`C:\Program Files\nodejs\node.exe`) : sans ce retrait,
 * `Files\nodejs\node.exe` passerait pour relatif. Deux espaces par dossier au plus, pour ne pas
 * avaler la suite de la phrase.
 */
const ABSOLU_AVEC_ESPACES = (() => {
  const mot = String.raw`[^\s\\/:*?"<>|` + '`' + String.raw`]+`
  const dossier = String.raw`${mot}(?: ${mot}){0,2}`
  return new RegExp(String.raw`[A-Za-z]:${SEPARATEUR}(?:${dossier}${SEPARATEUR})*(?:${mot})?`, 'gu')
})()

interface Citation {
  ligne: number
  debut: number
  chemin: string
}

/**
 * Les chemins relatifs d'un texte, à leur place, dans ce que l'utilisateur lit comme de la prose : ni
 * blocs de code, ni lignes techniques, ni adresses web, ni commandes. Ce qui est écarté est remplacé
 * par autant d'espaces, pour que les positions restent celles du texte.
 */
function citations(lignes: readonly string[]): Citation[] {
  const trouvees: Citation[] = []
  const blanchir = (trouve: string): string => ' '.repeat(trouve.length)
  let cloture: string | undefined
  for (const [ligne, brute] of lignes.entries()) {
    const marque = /^\s{0,3}(`{3,}|~{3,})/u.exec(brute)?.[1]
    if (cloture) {
      if (marque?.startsWith(cloture)) cloture = undefined
      continue
    }
    if (marque) {
      cloture = marque
      continue
    }
    if (brute.startsWith('AUTOWIN_')) continue
    const prose = brute
      .replace(URL, blanchir)
      .replace(COMMANDE_EN_LIGNE, blanchir)
      .replace(ABSOLU_AVEC_ESPACES, blanchir)
    for (const trouve of prose.matchAll(CHEMIN_RELATIF))
      if (!DOMAINE.test(trouve[1].split(/[\\/]/u)[0]))
        trouvees.push({ ligne, debut: trouve.index, chemin: trouve[1] })
  }
  return trouvees
}

/** Chemins de fichier relatifs cités dans une réponse, sans doublon, dans l'ordre du texte. */
export function cheminsRelatifsCites(reponse: string): string[] {
  return [...new Set(citations((reponse ?? '').split('\n')).map(({ chemin }) => chemin))]
}

/**
 * L'adresse complète des chemins qui EXISTENT sous l'un des dossiers, dans leur ordre de préférence.
 * Rien n'est deviné : un chemin introuvable n'a pas d'adresse, c'est au modèle de la donner.
 */
export async function adressesSurDisque(
  chemins: readonly string[],
  dossiers: readonly string[]
): Promise<Map<string, string>> {
  const adresses = new Map<string, string>()
  for (const chemin of chemins)
    for (const dossier of dossiers) {
      const complet = join(dossier, chemin)
      const existe = await stat(complet).then(
        () => true,
        () => false
      )
      if (!existe) continue
      adresses.set(chemin, complet)
      break
    }
  return adresses
}

/**
 * Le même texte, chaque chemin connu écrit en entier à sa place. Hors d'un code en ligne, Markdown
 * mangerait les barres inverses (`\.` devient `.`) : le chemin y entre. La cible d'un lien ou un
 * chemin collé à une balise prend des barres obliques, valables aussi sous Windows.
 */
export function ecrireLesCheminsEnEntier(
  reponse: string,
  adresses: ReadonlyMap<string, string>
): string {
  const lignes = reponse.split('\n')
  // De droite à gauche : écrire un chemin ne décale pas ceux qui restent à écrire sur sa ligne.
  for (const { ligne, debut, chemin } of citations(lignes).reverse()) {
    const complet = adresses.get(chemin)
    if (!complet) continue
    const avant = lignes[ligne].slice(0, debut)
    const apres = lignes[ligne].slice(debut + chemin.length)
    const dansDuCode = (avant.split('`').length - 1) % 2 === 1
    const obliques = complet.replaceAll('\\', '/')
    const ecrit = dansDuCode
      ? complet
      : avant.endsWith('](')
        ? /\s/u.test(obliques)
          ? encodeURI(obliques)
          : obliques
        : avant.endsWith('>')
          ? obliques
          : `\`${complet}\``
    lignes[ligne] = avant + ecrit + apres
  }
  return lignes.join('\n')
}

/** Les chemins en clair pour une consigne, les premiers seulement. */
export function nommerLesChemins(chemins: readonly string[]): string {
  const nommes = chemins.slice(0, CHEMINS_NOMMES_MAX).map((chemin) => `\`${chemin}\``)
  const reste = chemins.length - nommes.length
  return nommes.join(', ') + (reste > 0 ? ` et ${reste} autres` : '')
}

/** Ce qu'on renvoie à l'agent : réécrire la réponse, qui REMPLACE la précédente à l'écran. */
export function relanceCheminsComplets(chemins: string[]): string {
  return (
    `SYSTÈME: ta réponse cite des chemins incomplets : ${nommerLesChemins(chemins)}. ` +
    'L’utilisateur ne sait pas depuis quel dossier tu ' +
    'parles : il doit pouvoir copier chaque chemin tel quel. Ré-émets MAINTENANT ta réponse EN ' +
    'ENTIER, SANS aucune commande, avec le chemin complet de chaque fichier, disque compris ' +
    '(`D:\\Dossier\\sous-dossier\\fichier.ext`). Ne change rien d’autre. Elle REMPLACE la ' +
    'précédente à l’écran.'
  )
}
