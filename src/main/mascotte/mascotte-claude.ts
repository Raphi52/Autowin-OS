import type { NomEtatMascotte } from './mascotte'

/**
 * LE CRABE DE CLAUDE (demande : « pour le thème claude je veux que la mascotte soit celle de
 * claude », image jointe) : la petite figure pixel terracotta de Claude Code, relevée sur l'image en
 * une grille de 16 × 10 carrés — un corps de 12 × 8, un bras de 2 × 2 de chaque côté, deux yeux de
 * 1 × 2 et quatre pattes de 1 × 2. Dessinée en SVG `crispEdges` (aucune image, aucun script : la page
 * de la mascotte n'en admet pas) ; chaque mouvement avance d'un carré entier, pour rester pixel.
 * Mêmes calques que les autres styles (`.ob`, `.n`, `.z`, `.bu`, `.f`) : préchargement, croix et
 * compte marchent pareil.
 */

/** Côté d'un carré de la grille, en pixels de la fenêtre. */
const CARRE = 6
/** Le coin haut-gauche de la grille dans la fenêtre : la place au-dessus garde la bulle et le « z ». */
const GRILLE = { x: 12, y: 34 }
const COLONNES = 16
const RANGEES = 10

// couleur-fixe: le terracotta de la marque Claude (#d97757, celui du thème Ninja Claude) et l'encre
// de ses yeux ; la mascotte vit hors de la fenêtre, aucun jeton de thème ne l'atteint.
const TERRACOTTA = '#d97757'
const ENCRE = '#141413'

/** La fenêtre du crabe et ses repères, lus par `geometrieMascotte`. */
export const GEOMETRIE_DU_CRABE = {
  largeur: 120,
  hauteur: 104,
  // Le centre de son corps (colonnes 2 à 13, rangées 0 à 7).
  centre: { x: GRILLE.x + 8 * CARRE, y: GRILLE.y + 4 * CARRE },
  retraitCote: GRILLE.x,
  croix: { x: 98, y: 10, taille: 18 }
}

function carre(x: number, y: number, l: number, h: number, classe: string): string {
  return `<rect class="${classe}" x="${x}" y="${y}" width="${l}" height="${h}"/>`
}

export function htmlDuCrabe(lienFermer: string): string {
  const { largeur, hauteur, croix } = GEOMETRIE_DU_CRABE
  const corps = [
    carre(2, 0, 12, 8, 'co'),
    carre(0, 4, 2, 2, 'br bg'),
    carre(14, 4, 2, 2, 'br bd'),
    carre(4, 2, 1, 2, 'oe'),
    carre(11, 2, 1, 2, 'oe')
  ].join('')
  // Deux paires qui alternent quand il trotte : extérieures (a) et intérieures (b).
  const pattes = [
    carre(3, 8, 1, 2, 'pt pa'),
    carre(5, 8, 1, 2, 'pt pb'),
    carre(10, 8, 1, 2, 'pt pb'),
    carre(12, 8, 1, 2, 'pt pa')
  ].join('')
  const l = COLONNES * CARRE
  const h = RANGEES * CARRE
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Autowin — mascotte</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}
body{font-family:ui-monospace,Consolas,monospace;user-select:none}
.m{position:relative;width:${largeur}px;height:${hauteur}px}
.m i,.m a{position:absolute;font-style:normal}
.sh{display:block;left:${GRILLE.x + 2 * CARRE}px;top:${GRILLE.y + h - 3}px;width:${12 * CARRE}px;height:8px;border-radius:50%;background:radial-gradient(closest-side,#0008,#0000)}
.ob{display:block;left:${GRILLE.x}px;top:${GRILLE.y}px;width:${l}px;height:${h}px;cursor:pointer;touch-action:none;transition:scale .2s;transform-origin:50% 100%}
.ob:active{cursor:grabbing}
.m:hover .ob{scale:1.06}
.ob svg{display:block;width:${l}px;height:${h}px;overflow:visible}
.cr,.co,.br,.pt{fill:${TERRACOTTA}}
.oe{fill:${ENCRE}}
.cr,.br,.pt,.oe{transform-box:fill-box}
.oe{transform-origin:50% 100%;animation:cl 5s steps(1) infinite}
.cr{animation:re 3.2s steps(1) infinite}
.n{display:none;place-items:center;left:${4 * CARRE}px;top:${4 * CARRE}px;width:${8 * CARRE}px;height:${3 * CARRE}px;font-weight:900;font-size:15px;line-height:1;color:${ENCRE};pointer-events:none}
.n::after{position:static}
.z{display:none;left:${GRILLE.x + l - 8}px;top:${GRILLE.y - 18}px;font-weight:700;font-size:16px;line-height:1;color:${TERRACOTTA};animation:oz 2.4s infinite}
.bu{display:none;place-items:center;left:${GRILLE.x + 8 * CARRE - 11}px;top:4px;width:22px;height:22px;border-radius:4px;font-weight:900;font-size:15px;line-height:1;background:${TERRACOTTA};color:${ENCRE};box-shadow:0 0 0 2px ${ENCRE};animation:bu 1.2s steps(2) infinite}
.f{z-index:2;display:grid;place-items:center;left:${croix.x}px;top:${croix.y}px;width:${croix.taille}px;height:${croix.taille}px;border-radius:50%;background:#141413e6;box-shadow:0 0 0 1px #d977578c;color:#faf9f5;font-size:13px;line-height:1;text-decoration:none;cursor:pointer;opacity:0;transition:opacity .2s .4s}
.m:hover .f{opacity:1;transition-delay:0s}
.m:hover .z,.m:hover .bu{visibility:hidden}
@keyframes cl{0%,94%{transform:none}95%,98%{transform:scaleY(.5)}}
@keyframes re{0%,49%{transform:none}50%,100%{transform:translateY(1px)}}
@keyframes tr{0%,49%{transform:none}50%,100%{transform:translateY(-1px)}}
@keyframes bl{0%,49%{transform:translateY(-1px)}50%,100%{transform:none}}
@keyframes sa{0%,100%{translate:0 0}40%,60%{translate:0 -${2 * CARRE}px}}
@keyframes lv{0%,100%{transform:translateY(-2px)}50%{transform:translateY(-3px)}}
@keyframes tb{25%{translate:-${CARRE / 2}px 0}75%{translate:${CARRE / 2}px 0}}
@keyframes oz{0%{opacity:0;transform:none}50%{opacity:1}100%{opacity:0;transform:translate(4px,-8px)}}
@keyframes bu{50%{transform:translateY(-3px)}}
</style></head><body><div class="m"><i class="sh"></i><i class="ob" title="Ouvrir Autowin — glisser pour le déplacer"><svg viewBox="0 0 ${COLONNES} ${RANGEES}" shape-rendering="crispEdges" aria-hidden="true"><g class="cr">${corps}</g>${pattes}</svg><i class="n"></i></i><i class="z">z</i><i class="bu"></i><a class="f" href="#${lienFermer}" title="Fermer la mascotte (pour la rouvrir : Réglages · Interface)">×</a></div></body></html>`
}

/**
 * Les règles d'état du crabe. Au repos il respire (le corps descend d'un carré) et cligne des yeux ;
 * au travail il trotte sur place, pattes et pinces en alternance, le compte écrit sur son ventre ;
 * quand un fil attend il saute les pinces levées ; en échec il se fige (ni souffle ni clin d'œil), plus
 * sombre, et tremble sous un « ! ».
 */
export function reglesDuCrabe(
  etat: NomEtatMascotte,
  pastille: string | null
): Array<[string, string]> {
  const regles: Array<[string, string]> = []
  if (pastille) regles.push(['.n', 'display:grid'], ['.n::after', `content:"${pastille}"`])
  switch (etat) {
    case 'calme':
      regles.push(['.z', 'display:block'])
      break
    case 'travail':
      regles.push(
        ['.cr', 'animation:re .5s steps(1) infinite'],
        ['.pt.pa,.br.bg', 'animation:tr .5s steps(1) infinite'],
        ['.pt.pb,.br.bd', 'animation:bl .5s steps(1) infinite']
      )
      break
    case 'attente':
      regles.push(
        ['.ob', 'animation:sa .9s steps(3) infinite'],
        ['.br', 'animation:lv .9s steps(1) infinite'],
        ['.bu', 'display:grid'],
        ['.bu::after', 'content:"✓"']
      )
      break
    case 'probleme':
      regles.push(
        ['.ob', 'animation:tb .2s steps(2) infinite'],
        ['.co,.br,.pt', 'fill:#a84a33'],
        ['.cr,.oe', 'animation:none'],
        ['.bu', 'display:grid;background:#e5534b;color:#fff'],
        ['.bu::after', 'content:"!"']
      )
      break
  }
  return regles
}
