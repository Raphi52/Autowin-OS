/**
 * LES FONDS DE L'APPLICATION : leur famille, et ce que chacun montre. Leurs noms sont des textes
 * (`textes-ecrans/apparence.ts`, clé `fond.<code>`).
 *
 * Leurs couleurs de panneaux vivent ailleurs (scripts/theme-tableaux.mjs) : le fond et les panneaux se
 * choisissent séparément. Les couleurs écrites ici ne servent qu'au décor dessiné, qui ne suit aucun
 * thème : ce sont celles de la peinture.
 */
export type Matiere = 'lagon' | 'prairie' | 'papier' | 'marbre' | 'soie' | 'encre'

/** Les couleurs d'une matière, par nom d'uniforme ; une liste devient un tableau dans le dessin. */
export type Teintes = Record<string, string | string[]>

export interface FondCalcule {
  matiere: Matiere
  teintes: Teintes
}

type Couple = [number, number]

/** Ce que le dessin ajoute à une peinture, et de combien. Les zones (l'eau, ce qui luit) sont dans son relief. */
export interface Vie {
  /** Le décalage du premier plan sur le lointain, en hauteurs de page. */
  relief: number
  /** Les rides de l'eau, et la hauteur de l'horizon qui leur donne leur perspective (0 en bas). */
  eau?: number
  horizon?: number
  /** Les feuillages clairs et proches, couchés par le vent. */
  vent?: number
  /** Ce qui luit : sa lumière, son ondulation, les reflets de la nacre, l'éclat des étoiles. */
  lueur?: number
  onde?: number
  irise?: number
  etoiles?: number
  /** L'or, le cristal : la couleur et la force de la lumière qu'ils accrochent. */
  or?: [string, number]
  /** Une brume au loin : sa couleur et sa force. */
  brume?: [string, number]
  /** Des rais de lumière, et le point de la peinture d'où ils tombent. */
  rayons?: [string, number]
  source?: Couple
  /** Ce qui flotte : `taille` du grain le plus proche, `chute` qui décale chaque grain selon sa profondeur. */
  vol?: {
    sorte: 'lumiere' | 'petale' | 'feuille'
    nombre: number
    taille: number
    couleurs: [string, string]
    chute: Couple
  }
}

export type Fond = FondCalcule | { matiere: 'tableau'; vie: Vie }

const tableau = (vie: Vie): Fond => ({ matiere: 'tableau', vie })

// prettier-ignore
const EAU = { eau1: '#CCF1E0', eau2: '#80D9D1', eau3: '#30ADB6', eau4: '#087496', eau5: '#04547D' } // couleur-fixe: décor dessiné

// prettier-ignore
export const FONDS_DESSINES: Readonly<Record<string, Fond>> = {
  // Marbre blanc veiné d'or ; l'or est celui du thème clair.
  clair: { matiere: 'marbre', teintes: { pierre: '#F9F7F5', nuage: '#CCCED2', ombre: '#E7E4E0', veine: '#A3A6AC', fissure: '#80828A', or1: '#8F601C', or2: '#F5C666', eclat: '#FFF2C2' } }, // couleur-fixe: décor dessiné
  // Soie bleu nuit.
  sombre: { matiere: 'soie', teintes: { fond: '#030612', corps: '#081130', lustre: '#304D99', eclat: '#C7DBFF', contre: '#141C4D' } }, // couleur-fixe: décor dessiné
  // Encres indigo, bleu canard et corail dans l'eau claire.
  violet: { matiere: 'encre', teintes: { encre1: '#1F30CC', encre2: '#0AB3C2', encre3: '#FF8066' } }, // couleur-fixe: décor dessiné
  // Prairie au soleil couchant.
  orange: { matiere: 'prairie', teintes: {} },
  // Papier découpé, du bordeaux au crème.
  argile: { matiere: 'papier', teintes: { feuilles: ['#26080F', '#4A0E1A', '#741825', '#A32D32', '#CC5044', '#E67A5C', '#F2A680', '#F9CCAA', '#FBE7CF'] } }, // couleur-fixe: décor dessiné
  // Un lagon vu du ciel, sur un sable rose.
  barbie: { matiere: 'lagon', teintes: { ...EAU, sable1: '#F3C3D0', sable2: '#FDE0E7', mouille: '#D794A9' } }, // couleur-fixe: décor dessiné
  // Marbre rose, veines d'or rose.
  petale: { matiere: 'marbre', teintes: { pierre: '#FCF3F3', nuage: '#E2C9CE', ombre: '#F3E1E3', veine: '#C2A0A8', fissure: '#A27F88', or1: '#A0525F', or2: '#F0B5A6', eclat: '#FFEDE4' } }, // couleur-fixe: décor dessiné
  // Encre noire et rose vif.
  rosenoir: { matiere: 'encre', teintes: { encre1: '#14101A', encre2: '#FF2D87', encre3: '#FF8FC0' } }, // couleur-fixe: décor dessiné
  // Soie framboise.
  framboise: { matiere: 'soie', teintes: { fond: '#12040C', corps: '#330B22', lustre: '#99305F', eclat: '#FFD1E5', contre: '#4D1438' } }, // couleur-fixe: décor dessiné

  // Le jour.
  // Un cerisier pleureur centenaire au-dessus d'un étang, dans la brume du matin.
  sakura: tableau({ relief: .022, eau: .6, horizon: .50, vent: 1, brume: ['#F4ECEE', .40], vol: { sorte: 'petale', nombre: 70, taille: .034, couleurs: ['#F7C3D2', '#FFF0F3'], chute: [.026, -.042] } }), // couleur-fixe: décor dessiné
  // Une voûte de glycines que le soleil traverse.
  glycine: tableau({ relief: .026, vent: 1.1, brume: ['#F7F2FB', .30], rayons: ['#FFF3DC', .26], source: [.56, 1.15], vol: { sorte: 'petale', nombre: 44, taille: .030, couleurs: ['#CDB2EA', '#F3EAFB'], chute: [.016, -.036] } }), // couleur-fixe: décor dessiné
  // Une mer de nuages au lever du jour.
  nuages: tableau({ relief: .026, onde: .9, lueur: .16, brume: ['#FFDCC8', .45] }), // couleur-fixe: décor dessiné
  // Des dunes au petit matin, le sable souffle sur les crêtes.
  dunes: tableau({ relief: .020, or: ['#FFB778', .22], brume: ['#FFC7A0', .34], vol: { sorte: 'lumiere', nombre: 150, taille: .012, couleurs: ['#FFC48E', '#FFE6C8'], chute: [.115, .010] } }), // couleur-fixe: décor dessiné
  // Le cœur d'un glacier.
  glacier: tableau({ relief: .026, eau: .7, horizon: .34, lueur: .13, or: ['#E2F8FF', .13] }), // couleur-fixe: décor dessiné
  // Un étang aux nymphéas, peint au couteau.
  nympheas: tableau({ relief: .016, eau: .55, horizon: .82, vent: .9, or: ['#FFE9C4', .20] }), // couleur-fixe: décor dessiné
  // Un plafond rocaille : stuc doré et ciel ouvert.
  fresque: tableau({ relief: .026, or: ['#FFDF9A', .60], brume: ['#FFF3E4', .26] }), // couleur-fixe: décor dessiné
  // Porcelaine blanche, jardin au bleu de cobalt, fleurs en relief.
  porcelaine: tableau({ relief: .014, or: ['#FFF1CC', .50] }), // couleur-fixe: décor dessiné
  // Céladon brisé, réparé à l'or.
  kintsugi: tableau({ relief: .010, or: ['#FFDE95', .85] }), // couleur-fixe: décor dessiné
  // Un paravent à la feuille d'or.
  paravent: tableau({ relief: .012, or: ['#FFE08A', .42] }), // couleur-fixe: décor dessiné

  // La nuit.
  // Laque noire, nacre et poudre d'or.
  laque: tableau({ relief: .010, or: ['#FFE7B8', .70], irise: .13 }), // couleur-fixe: décor dessiné
  // Une nature morte hollandaise.
  bouquet: tableau({ relief: .020, vent: .55, or: ['#FFDDB4', .26], vol: { sorte: 'lumiere', nombre: 46, taille: .012, couleurs: ['#FFD9A0', '#FFEFD6'], chute: [.006, .008] } }), // couleur-fixe: décor dessiné
  // Des plumes de paon.
  paon: tableau({ relief: .018, vent: .45, or: ['#B8E6B8', .55], irise: .05 }), // couleur-fixe: décor dessiné
  // L'intérieur d'une géode d'améthyste.
  amethyste: tableau({ relief: .022, lueur: .22, or: ['#F0E2FF', .55] }), // couleur-fixe: décor dessiné
  // Des érables rouges au-dessus d'une eau noire.
  automne: tableau({ relief: .022, eau: .65, horizon: .44, vent: 1, lueur: .12, brume: ['#6A3A2C', .22], vol: { sorte: 'feuille', nombre: 34, taille: .044, couleurs: ['#C22A1E', '#F0872E'], chute: [.022, -.046] } }), // couleur-fixe: décor dessiné
  // Une forêt ancienne ; le soleil entre dans la brume.
  foret: tableau({ relief: .024, eau: .9, horizon: .50, vent: .8, rayons: ['#FFD68E', .34], source: [.90, 1.02], brume: ['#C9C79A', .16], vol: { sorte: 'lumiere', nombre: 90, taille: .013, couleurs: ['#FFE3A0', '#FFF6DC'], chute: [.006, .010] } }), // couleur-fixe: décor dessiné
  // Une vague à contre-jour.
  vague: tableau({ relief: .024, eau: .9, horizon: .40, onde: .9, or: ['#FFC670', .38], vol: { sorte: 'lumiere', nombre: 120, taille: .014, couleurs: ['#FFBE74', '#FFE7C0'], chute: [-.034, .014] } }), // couleur-fixe: décor dessiné
  // Une méduse dans le bleu profond.
  abysses: tableau({ relief: .026, onde: 1.5, lueur: .34, rayons: ['#7CC7EC', .20], source: [.48, 1.22], vol: { sorte: 'lumiere', nombre: 130, taille: .012, couleurs: ['#9CCFEA', '#E6F6FF'], chute: [.004, -.010] } }), // couleur-fixe: décor dessiné
  // Une aurore sur un lac gelé.
  aurore: tableau({ relief: .018, eau: .12, horizon: .47, onde: 1.5, lueur: .60, etoiles: .5 }),
  // La Voie lactée, et son reflet sur le sel.
  etoiles: tableau({ relief: .014, eau: .16, horizon: .42, etoiles: .9 }),
}

export type FamilleDeFond = 'autowin' | 'tableau' | 'matiere'

export interface FondPropose {
  code: string
  famille: FamilleDeFond
  /** Une peinture de nuit : ses panneaux de verre sont sombres. */
  nuit?: true
}

/**
 * Les fonds, dans l'ordre de la planche de vignettes (assets/apparence/vignettes.webp). Le Quartier est
 * le décor habituel de l'Accueil : choisi ici, il garde sa scène vivante et gagne des panneaux au choix.
 */
const PROPOSES = [
  { code: 'quartier', famille: 'autowin' },
  { code: 'clair', famille: 'matiere' },
  { code: 'sombre', famille: 'matiere', nuit: true },
  { code: 'violet', famille: 'matiere' },
  { code: 'orange', famille: 'matiere' },
  { code: 'argile', famille: 'matiere' },
  { code: 'barbie', famille: 'matiere' },
  { code: 'petale', famille: 'matiere' },
  { code: 'rosenoir', famille: 'matiere' },
  { code: 'framboise', famille: 'matiere', nuit: true },
  { code: 'sakura', famille: 'tableau' },
  { code: 'glycine', famille: 'tableau' },
  { code: 'nuages', famille: 'tableau' },
  { code: 'dunes', famille: 'tableau' },
  { code: 'glacier', famille: 'tableau' },
  { code: 'nympheas', famille: 'tableau' },
  { code: 'fresque', famille: 'tableau' },
  { code: 'porcelaine', famille: 'tableau' },
  { code: 'kintsugi', famille: 'tableau' },
  { code: 'paravent', famille: 'tableau' },
  { code: 'laque', famille: 'tableau', nuit: true },
  { code: 'bouquet', famille: 'tableau', nuit: true },
  { code: 'paon', famille: 'tableau', nuit: true },
  { code: 'amethyste', famille: 'tableau', nuit: true },
  { code: 'automne', famille: 'tableau', nuit: true },
  { code: 'foret', famille: 'tableau', nuit: true },
  { code: 'vague', famille: 'tableau', nuit: true },
  { code: 'abysses', famille: 'tableau', nuit: true },
  { code: 'aurore', famille: 'tableau', nuit: true },
  { code: 'etoiles', famille: 'tableau', nuit: true }
] as const satisfies readonly FondPropose[]

export type CodeDeFond = (typeof PROPOSES)[number]['code']

export const FONDS: readonly (FondPropose & { code: CodeDeFond })[] = PROPOSES
