#!/usr/bin/env node
/**
 * COULEURS DES TABLEAUX VIVANTS : calcule la palette de chaque fond pour des panneaux clairs, teintés et noirs.
 *
 * Le fond (Réglages d'apparence) et les panneaux se choisissent séparément : 30 fonds, chacun lisible
 * sur des panneaux clairs, à sa teinte, noirs ou en verre. Personne ne règle 90 palettes à l'œil : chaque fond ne
 * porte que ses couleurs de peintre (PALETTES), et ce script en tire les surfaces, les traits et les
 * textes, en poussant chaque teinte jusqu'à 4,5:1 sur la surface la moins favorable.
 *
 * Sortie : src/renderer/src/assets/theme-tableaux.palettes.css (jetons `--tv-*`), que
 * theme-tableaux.css branche sur les jetons communs de l'app (`--text`, `--bg-0`…).
 *
 * Usage : node scripts/theme-tableaux.mjs     réécrit la feuille
 * Ajouter un fond : une ligne dans PALETTES et une dans FONDS, ses images dans assets/apparence/, son
 * dessin dans src/renderer/src/apparence/fonds.ts, puis relancer.
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Les couleurs de chaque fond, prises dans sa peinture : surface et textes de ses propres panneaux,
 * accent, métal des liserés, états (alerte, en cours, information), corps du voile.
 */
const PALETTES = {
  quartier: {
    surface: '#FFFFFF',
    texte: '#1B2330',
    second: '#535F72',
    accent: '#A3491B',
    surAccent: '#FFFFFF',
    err: '#C5302A',
    warn: '#D98A1E',
    info: '#2C6E9E',
    surFond: '#1B2330',
    voile: '#EEF5FB',
    metal: '#C98A4B'
  },
  clair: {
    surface: '#FFFFFF',
    texte: '#15171F',
    second: '#555B6C',
    accent: '#8A5E14',
    surAccent: '#FFFFFF',
    err: '#D92D20',
    warn: '#E08A00',
    info: '#4560C2',
    surFond: '#15171F',
    voile: '#FAF9F7',
    metal: '#D9A441'
  },
  sombre: {
    nuit: true,
    surface: '#171D34',
    texte: '#EEF0F7',
    second: '#B3B9CC',
    accent: '#D9B26A',
    surAccent: '#1A1408',
    err: '#FF6B5E',
    warn: '#F5B912',
    info: '#8CA4F0',
    surFond: '#FFFFFF',
    voile: '#060C22',
    metal: '#E4BE76'
  },
  violet: {
    surface: '#FFFFFF',
    texte: '#17182B',
    second: '#585B74',
    accent: '#5F4BEA',
    surAccent: '#FFFFFF',
    err: '#DB2F3A',
    warn: '#E88A1A',
    info: '#5F4BEA',
    surFond: '#17182B',
    voile: '#F7F4EE',
    metal: '#8FE3F5'
  },
  orange: {
    surface: '#FFFFFF',
    texte: '#141416',
    second: '#57575F',
    accent: '#A34E08',
    surAccent: '#FFFFFF',
    err: '#D92D20',
    warn: '#F59E0B',
    info: '#3F3F46',
    surFond: '#FFFFFF',
    voile: '#181616',
    metal: '#F9A825'
  },
  argile: {
    surface: '#FBF6F0',
    texte: '#2A2622',
    second: '#635A51',
    accent: '#9C4220',
    surAccent: '#FFFFFF',
    err: '#C2362A',
    warn: '#DE8A1C',
    info: '#2F8780',
    surFond: '#34141A',
    voile: '#FFF2E4',
    metal: '#F2B48F'
  },
  barbie: {
    surface: '#FFFFFF',
    texte: '#2A0F1E',
    second: '#7A4A62',
    accent: '#C8126F',
    surAccent: '#FFFFFF',
    err: '#D3222A',
    warn: '#F08C1E',
    info: '#7A5CF0',
    surFond: '#2A0F1E',
    voile: '#FFF0F7',
    metal: '#FFD3E7'
  },
  petale: {
    surface: '#FFFFFF',
    texte: '#2B1A20',
    second: '#6E5560',
    accent: '#A63E66',
    surAccent: '#FFFFFF',
    err: '#CF2F2A',
    warn: '#E0902E',
    info: '#6F7FC4',
    surFond: '#2B1A20',
    voile: '#FDF6F6',
    metal: '#F4C8B4'
  },
  rosenoir: {
    surface: '#FFFFFF',
    texte: '#111111',
    second: '#5A5A5E',
    accent: '#C8125F',
    surAccent: '#FFFFFF',
    err: '#D6202B',
    warn: '#F0921E',
    info: '#17131C',
    surFond: '#111111',
    voile: '#FAF6F4',
    metal: '#FF7FB6'
  },
  framboise: {
    nuit: true,
    surface: '#33182A',
    texte: '#F9EBF2',
    second: '#D5BBC8',
    accent: '#FF8FC2',
    surAccent: '#2A0A1A',
    err: '#FF6F62',
    warn: '#F7BE2C',
    info: '#B7A6FF',
    surFond: '#FFFFFF',
    voile: '#18050F',
    metal: '#FFC2DD'
  },
  sakura: {
    surface: '#FFFFFF',
    texte: '#2C1A20',
    second: '#6F545D',
    accent: '#B23A63',
    surAccent: '#FFFFFF',
    err: '#CF2B36',
    warn: '#E0902E',
    info: '#4F8466',
    surFond: '#2C1A20',
    voile: '#FCF3F5',
    metal: '#F3BFCF'
  },
  glycine: {
    surface: '#FFFFFF',
    texte: '#20182E',
    second: '#5F5574',
    accent: '#6B45B8',
    surAccent: '#FFFFFF',
    err: '#C92F4B',
    warn: '#D98A1E',
    info: '#3F7FA8',
    surFond: '#20182E',
    voile: '#F8F4FC',
    metal: '#D3C2F4'
  },
  nuages: {
    surface: '#FFFFFF',
    texte: '#2B1F2C',
    second: '#6A5664',
    accent: '#B0483F',
    surAccent: '#FFFFFF',
    err: '#C5262E',
    warn: '#E38A1C',
    info: '#3F7E96',
    surFond: '#2B1F2C',
    voile: '#FFF3EC',
    metal: '#F6C3A0'
  },
  dunes: {
    surface: '#FFFFFF',
    texte: '#2E1B14',
    second: '#6D5145',
    accent: '#A8481C',
    surAccent: '#FFFFFF',
    err: '#C4281E',
    warn: '#DE8B1A',
    info: '#5B5C9A',
    surFond: '#2E1B14',
    voile: '#FFF1E5',
    metal: '#F5B172'
  },
  glacier: {
    surface: '#FFFFFF',
    texte: '#0C2233',
    second: '#46606F',
    accent: '#0B6A93',
    surAccent: '#FFFFFF',
    err: '#CC2A36',
    warn: '#D98612',
    info: '#2459B8',
    surFond: '#0C2233',
    voile: '#EEF8FB',
    metal: '#B7E3F0'
  },
  nympheas: {
    surface: '#FFFFFF',
    texte: '#1F2436',
    second: '#565D78',
    accent: '#5A4E9C',
    surAccent: '#FFFFFF',
    err: '#BF3350',
    warn: '#D28A22',
    info: '#2F7F78',
    surFond: '#1F2436',
    voile: '#F4F3FA',
    metal: '#C6BFEA'
  },
  fresque: {
    surface: '#FFFDF8',
    texte: '#2C241A',
    second: '#6A5C49',
    accent: '#8C6420',
    surAccent: '#FFFFFF',
    err: '#BE3A2C',
    warn: '#D28D1C',
    info: '#3B8482',
    surFond: '#2C241A',
    voile: '#FBF6ED',
    metal: '#E6C277'
  },
  porcelaine: {
    surface: '#FFFFFF',
    texte: '#101B3A',
    second: '#4C587A',
    accent: '#1F45B0',
    surAccent: '#FFFFFF',
    err: '#C82A3A',
    warn: '#D2881A',
    info: '#2E7C9E',
    surFond: '#101B3A',
    voile: '#F7F8FC',
    metal: '#C9D6F5'
  },
  kintsugi: {
    surface: '#FFFFFF',
    texte: '#1A2A22',
    second: '#506258',
    accent: '#80601A',
    surAccent: '#FFFFFF',
    err: '#BE3B28',
    warn: '#CF8A1C',
    info: '#3E7C68',
    surFond: '#1A2A22',
    voile: '#F1F7F1',
    metal: '#E4B95C'
  },
  paravent: {
    surface: '#FFFDF6',
    texte: '#2A1E0C',
    second: '#675637',
    accent: '#8A5A0C',
    surAccent: '#FFFFFF',
    err: '#BC3020',
    warn: '#CE8412',
    info: '#2F6E58',
    surFond: '#2A1E0C',
    voile: '#FDF4DC',
    metal: '#EBC157'
  },
  laque: {
    nuit: true,
    surface: '#1B1612',
    texte: '#F8F1E4',
    second: '#C9BCA6',
    accent: '#E0B65E',
    surAccent: '#1C1406',
    err: '#FF6A58',
    warn: '#F6BE3A',
    info: '#8FD0C0',
    surFond: '#FFFFFF',
    voile: '#0C0907',
    metal: '#E8C472'
  },
  bouquet: {
    nuit: true,
    surface: '#1B1D20',
    texte: '#FCFAF4',
    second: '#DBD9D2',
    accent: '#E4BD73',
    surAccent: '#20190D',
    err: '#FF6E62',
    warn: '#F4B942',
    info: '#A9C08A',
    surFond: '#FFFFFF',
    voile: '#0C0E10',
    metal: '#E4BD73'
  },
  paon: {
    nuit: true,
    surface: '#0E2426',
    texte: '#EAF6F1',
    second: '#AFC8C2',
    accent: '#D8B456',
    surAccent: '#151003',
    err: '#FF6F5E',
    warn: '#F2BC3E',
    info: '#63C7C9',
    surFond: '#FFFFFF',
    voile: '#051012',
    metal: '#D6BE62'
  },
  amethyste: {
    nuit: true,
    surface: '#251638',
    texte: '#F5EEFC',
    second: '#CBBBDD',
    accent: '#C9A2FF',
    surAccent: '#1E0B36',
    err: '#FF6E78',
    warn: '#F6BC40',
    info: '#8FB6FF',
    surFond: '#FFFFFF',
    voile: '#140920',
    metal: '#D6BCFA'
  },
  automne: {
    nuit: true,
    surface: '#2A1310',
    texte: '#FBECE4',
    second: '#D6B6A8',
    accent: '#FFA15C',
    surAccent: '#2A0F04',
    err: '#FF6A5A',
    warn: '#F8C040',
    info: '#B9C27E',
    surFond: '#FFFFFF',
    voile: '#160806',
    metal: '#F9A55E'
  },
  foret: {
    nuit: true,
    surface: '#14261A',
    texte: '#EEF6E8',
    second: '#B9CBB2',
    accent: '#E3C36A',
    surAccent: '#191403',
    err: '#FF7462',
    warn: '#F3BE3F',
    info: '#8FD08A',
    surFond: '#FFFFFF',
    voile: '#08120A',
    metal: '#E0CB7E'
  },
  vague: {
    nuit: true,
    surface: '#0C2A2B',
    texte: '#EAF8F4',
    second: '#ACCCC6',
    accent: '#FFBE6A',
    surAccent: '#221203',
    err: '#FF7A62',
    warn: '#F9C24A',
    info: '#5FD0BC',
    surFond: '#FFFFFF',
    voile: '#041618',
    metal: '#FBC272'
  },
  abysses: {
    nuit: true,
    surface: '#0B1F38',
    texte: '#EAF4FC',
    second: '#AFC5DA',
    accent: '#8FD3F5',
    surAccent: '#04182A',
    err: '#FF7673',
    warn: '#F5BE4C',
    info: '#9FB4FF',
    surFond: '#FFFFFF',
    voile: '#030F20',
    metal: '#B4DDF2'
  },
  aurore: {
    nuit: true,
    surface: '#10222A',
    texte: '#E9F7F1',
    second: '#AAC6C0',
    accent: '#6FE3A4',
    surAccent: '#04210F',
    err: '#FF7470',
    warn: '#F4BF48',
    info: '#A99BFF',
    surFond: '#FFFFFF',
    voile: '#050E14',
    metal: '#86EDB6'
  },
  etoiles: {
    nuit: true,
    surface: '#171B36',
    texte: '#EEF0FB',
    second: '#B7BDD9',
    accent: '#F0C79A',
    surAccent: '#23150A',
    err: '#FF7575',
    warn: '#F5BD4A',
    info: '#93B0FF',
    surFond: '#FFFFFF',
    voile: '#090B1C',
    metal: '#D5D9F0'
  }
}

/**
 * La famille de chaque fond, et les deux couleurs extrêmes (la plus sombre, la plus claire) de son
 * image floue, relevées à sa fabrication : c'est sur elles que se règle l'épaisseur du verre.
 */
export const FONDS = {
  quartier: { famille: 'autowin', extremes: ['#4E482A', '#CFE0EE'] },
  clair: { famille: 'matiere', extremes: ['#A5895F', '#F4F2EE'] },
  sombre: { famille: 'matiere', extremes: ['#091130', '#4B6AC2'] },
  violet: { famille: 'matiere', extremes: ['#212796', '#F5F4EE'] },
  orange: { famille: 'matiere', extremes: ['#4B461F', '#FDEFCC'] },
  argile: { famille: 'matiere', extremes: ['#611C1F', '#F4E1CA'] },
  barbie: { famille: 'matiere', extremes: ['#07567D', '#C0EEEA'] },
  petale: { famille: 'matiere', extremes: ['#B47F86', '#F8EEED'] },
  rosenoir: { famille: 'matiere', extremes: ['#1D1C1F', '#F5F4EE'] },
  framboise: { famille: 'matiere', extremes: ['#320B21', '#C5508A'] },
  sakura: { famille: 'tableau', extremes: ['#6C6556', '#FCF6F2'] },
  glycine: { famille: 'tableau', extremes: ['#564A37', '#EDE5E5'] },
  nuages: { famille: 'tableau', extremes: ['#6D647C', '#FCD395'] },
  dunes: { famille: 'tableau', extremes: ['#473E4E', '#FECA7A'] },
  glacier: { famille: 'tableau', extremes: ['#022B65', '#B1EEF1'] },
  nympheas: { famille: 'tableau', extremes: ['#5A5D58', '#DEB7A5'] },
  fresque: { famille: 'tableau', extremes: ['#A27845', '#D1C8B1'] },
  porcelaine: { famille: 'tableau', extremes: ['#4D5D9D', '#E9E9ED'] },
  kintsugi: { famille: 'tableau', extremes: ['#27230A', '#AAAD87'] },
  paravent: { famille: 'tableau', extremes: ['#60592C', '#EAAC42'] },
  laque: { famille: 'tableau', extremes: ['#010100', '#A18A72'] },
  bouquet: { famille: 'tableau', extremes: ['#171109', '#C6AA83'] },
  paon: { famille: 'tableau', extremes: ['#020602', '#60481B'] },
  amethyste: { famille: 'tableau', extremes: ['#110315', '#B68BB6'] },
  automne: { famille: 'tableau', extremes: ['#1D1009', '#AE552B'] },
  foret: { famille: 'tableau', extremes: ['#151806', '#C8A56E'] },
  vague: { famille: 'tableau', extremes: ['#011D13', '#EDA539'] },
  abysses: { famille: 'tableau', extremes: ['#000F1E', '#BDA09B'] },
  aurore: { famille: 'tableau', extremes: ['#10151D', '#66987A'] },
  etoiles: { famille: 'tableau', extremes: ['#151720', '#7C8BB2'] }
}

/** Les fonds de nuit : leur verre est sombre, celui des autres est clair. */
export const NUITS = Object.keys(PALETTES).filter((code) => PALETTES[code].nuit)

const rvb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const hexa = (c) =>
  `#${c
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`

/** `part` va de 0 (la première couleur) à 1 (la seconde). */
export function meler(a, b, part) {
  const [x, y] = [rvb(a), rvb(b)]
  return hexa(x.map((v, i) => v + (y[i] - v) * part))
}

function clarte(h) {
  const [r, v, b] = rvb(h).map((c) =>
    c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4
  )
  return 0.2126 * r + 0.7152 * v + 0.0722 * b
}

/** Le rapport de contraste des règles d'accessibilité : 4,5 au moins pour un texte. */
export function contraste(a, b) {
  const [x, y] = [clarte(a), clarte(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Un peu au-dessus de la règle : un arrondi ne doit pas la faire manquer. */
const SEUIL = 4.6

/** La même teinte, poussée vers `vers` jusqu'à se lire sur le moins favorable des `fonds`. */
function lisible(teinte, fonds, vers) {
  const tient = (c) => fonds.every((fond) => contraste(c, fond) >= SEUIL)
  for (let part = 0; part < 1; part += 0.04) {
    const c = meler(teinte, vers, part)
    if (tient(c)) return c
  }
  return vers
}

/**
 * Ce que devient la palette d'un fond sous des panneaux `clair` (« Clair »), `sombre` (« Selon le fond » :
 * de nuit, à la teinte du fond) ou `noir` (« Sombre » : du noir et des gris neutres, l'accent du fond).
 */
function paletteDesPanneaux(code, panneaux) {
  const p = PALETTES[code]
  if (panneaux === 'noir')
    return { ...p, nuit: true, surface: '#000000', texte: '#F2F2F2', second: '#B8B8B8' }
  if (panneaux === 'clair' && p.nuit)
    return { ...p, nuit: false, surface: '#FFFFFF', texte: '#15171F', second: '#555B6C' }
  if (panneaux === 'sombre' && !p.nuit)
    return {
      ...p,
      nuit: true,
      surface: meler('#141826', p.accent, 0.08),
      texte: '#EEF0F7',
      second: '#B3B9CC'
    }
  return p
}

/** Les jetons d'un fond sous des panneaux `clair`, `sombre` ou `noir`, par nom (sans `--tv-`). */
export function jetons(code, panneaux) {
  const origine = PALETTES[code]
  const p = paletteDesPanneaux(code, panneaux)
  const noir = panneaux === 'noir'
  const carte = noir ? p.surface : meler(p.surface, p.accent, p.nuit ? 0.05 : 0.02)
  const relevee = meler(carte, p.texte, noir ? 0.1 : p.nuit ? 0.07 : 0.05)
  // Rien n'est plus sombre que le noir : un champ s'y détache en s'éclaircissant.
  const creux =
    p.nuit && !noir ? meler(carte, '#000000', 0.3) : meler(carte, p.texte, noir ? 0.055 : 0.025)
  const fonds = [carte, relevee, creux]
  const lire = (teinte) => lisible(teinte, fonds, p.texte)
  const accent = lire(p.accent)
  const surAccent = [p.surAccent, '#FFFFFF', '#14110A']
    .map((c) => ({ c, note: contraste(c, accent) }))
    .reduce((mieux, essai) => (mieux.note >= SEUIL || mieux.note >= essai.note ? mieux : essai)).c
  return {
    carte,
    relevee,
    creux,
    texte: p.texte,
    second: lire(p.second),
    faible: lire(meler(p.second, carte, 0.22)),
    accent,
    'accent-texte': accent,
    'accent-vif': meler(accent, p.nuit ? '#FFFFFF' : p.texte, 0.18),
    'accent-pale': meler(carte, accent, p.nuit ? 0.3 : 0.16),
    'sur-accent': surAccent,
    or: lire(p.nuit ? origine.metal : p.accent),
    'or-vif': lire(meler(origine.metal, p.nuit ? '#FFFFFF' : p.texte, 0.12)),
    metal: origine.metal,
    ok: lire(p.nuit ? '#8CCB7E' : '#3A7A35'),
    warn: lire(p.warn),
    err: lire(p.err),
    info: lire(p.info),
    cyan: lire(meler(p.second, p.info, 0.45)),
    violet: lire(meler(p.accent, p.info, 0.5)),
    'sur-fond': origine.surFond,
    'voile-page': origine.voile,
    'voile-rvb': rvb(p.texte).join(', '),
    'carte-rvb': rvb(carte).join(', ')
  }
}

/**
 * L'ÉPAISSEUR DU VERRE : la plus mince qui garde les textes à 4,5:1 sur le point le plus clair et le
 * plus sombre de l'`image` floue vue au travers. Une épaisseur unique (52 %) rendait le texte illisible
 * sur les fonds qui passent du noir au blanc. L'`image` est celle du fond, sauf sur l'Accueil, qui garde
 * le village (`quartier`) sous tous les fonds.
 */
export function PARTS_DE_VERRE(code, panneaux, image = code) {
  const j = jetons(code, panneaux)
  for (let part = 0.5; part < 0.94; part += 0.02) {
    const tient = FONDS[image].extremes.every((extreme) =>
      [j.texte, j.second].every((t) => contraste(t, meler(extreme, j.carte, part)) >= 4.5)
    )
    if (tient) return Math.round(part * 100) / 100
  }
  return 0.94
}

const PEINTURES = {
  autowin: () => './quartier/falaise.avif',
  tableau: (code) => `./apparence/fonds/${code}.webp`,
  // Une matière est calculée par la carte graphique : son image floue tient la place en attendant.
  matiere: (code) => `./apparence/flous/${code}.webp`
}

export function genererPalettes() {
  const tete = ":root[data-theme^='tableaux-']"
  const blocs = Object.entries(FONDS).flatMap(([code, { famille }]) => {
    const fond = `${tete}[data-tableau='${code}'] {
  --tv-peinture: url('${PEINTURES[famille](code)}');
  --tv-flou: url('./apparence/flous/${code}.webp');
}`
    const panneaux = ['clair', 'sombre'].map((base) => {
      const lignes = Object.entries(jetons(code, base)).map(([nom, v]) => `  --tv-${nom}: ${v};`)
      lignes.push(
        `  --tv-part-de-verre: ${PARTS_DE_VERRE(code, base)};`,
        `  --tv-part-de-verre-accueil: ${PARTS_DE_VERRE(code, base, 'quartier')};`
      )
      return `:root[data-theme='tableaux-${base}'][data-tableau='${code}'] {\n${lignes.join('\n')}\n}`
    })
    // Le noir garde le thème sombre (ses couches, sa clarté) : seules les couleurs qui changent sont réécrites.
    const teintes = jetons(code, 'sombre')
    const noirs = Object.entries(jetons(code, 'noir'))
      .filter(([nom, v]) => v !== teintes[nom])
      .map(([nom, v]) => `  --tv-${nom}: ${v};`)
    const noir = `:root[data-theme='tableaux-sombre'][data-tableau='${code}'][data-panneaux='noir'] {\n${noirs.join('\n')}\n}`
    return [fond, ...panneaux, noir]
  })
  return `/* FICHIER GENERE par scripts/theme-tableaux.mjs -- ne pas modifier a la main.
   Les couleurs des ${Object.keys(FONDS).length} fonds, sous des panneaux clairs, teintes et noirs. */\n\n${blocs.join('\n\n')}\n`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sortie = new URL('../src/renderer/src/assets/theme-tableaux.palettes.css', import.meta.url)
  writeFileSync(fileURLToPath(sortie), genererPalettes())
  console.log(
    `theme-tableaux.palettes.css : ${Object.keys(FONDS).length} fonds, trois palettes chacun`
  )
}
