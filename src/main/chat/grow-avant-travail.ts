/**
 * LE BILAN GROW D'UN TOUR, côté app : attendu au début d'une demande d'action, rendu par l'outil
 * `grow_bilan`. Le pourquoi et le verrou lui-même : `src/shared/garde-grow-avant-travail.ts`.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { cheminRegistreReservations } from '../fichiers/reservation-fichiers-app'
import { nativeSkills } from '../app/native-registry'
import {
  FAMILLES_GROW,
  NOM_DOSSIER_GROW,
  nomDuFichierGrow
} from '../../shared/garde-grow-avant-travail'
import { isRecord } from '../../shared/is-record'

/** « rien », « ok » : une case cochée sans regarder. Un constat et son motif dépassent toujours. */
const CONSTAT_MIN = 12

/** Ce que le balayage laisse au travail : l'ajout (ou pourquoi aucun), et ce qui est déjà là. */
interface BilanPourLeRun {
  retenu: string
  existants: string[]
}

/** Le bilan de la demande en cours de chaque fil : un run lancé ensuite le reçoit. */
const bilanParFil = new Map<string, BilanPourLeRun>()

const fichierDuFil = (fil: string): string =>
  join(dirname(cheminRegistreReservations()), NOM_DOSSIER_GROW, nomDuFichierGrow(fil))

/** Pose le verrou : les modifications de ce fil attendent le bilan. */
export function exigerBilanGrow(fil: string): void {
  bilanParFil.delete(fil)
  const fichier = fichierDuFil(fil)
  mkdirSync(dirname(fichier), { recursive: true })
  writeFileSync(fichier, JSON.stringify({ depuis: Date.now() }), 'utf8')
}

/** Ce que le balayage a retenu pour la demande en cours de ce fil. */
export function retenuParGrow(fil: string | undefined): string | undefined {
  return fil ? bilanParFil.get(fil)?.retenu : undefined
}

/** Retire le verrou d'un tour auquel grow ne s'applique pas, avec ce qu'un tour d'avant avait retenu. */
export function oublierBilanGrow(fil: string): void {
  bilanParFil.delete(fil)
  leverLeVerrou(fil)
}

function leverLeVerrou(fil: string): void {
  rmSync(fichierDuFil(fil), { force: true })
}

export function bilanGrowAttendu(fil: string | undefined): boolean {
  return Boolean(fil) && existsSync(fichierDuFil(fil as string))
}

/** L'utilisateur a-t-il laissé grow allumée (Réglages › Skills) ? */
export function growActivee(): boolean {
  return nativeSkills().find((s) => s.id === 'grow')?.enabled !== false
}

export interface BilanGrowRendu {
  retenu: string
  manques: string[]
}

/**
 * Les constats, famille par famille. Une clé nomme une famille, ou plusieurs du MÊME groupe quand le même
 * constat vaut pour elles (« outil, skill » : « existe : … ») : le balayage reste complet sans coûter une
 * phrase par case. Un seul groupe par clé : c'est ce qui empêche de tout cocher d'une phrase.
 */
function constatsParFamille(brut: unknown): Map<string, string> {
  let lus = brut
  // Une commande écrite en texte porte parfois son objet en chaîne JSON.
  if (typeof lus === 'string') {
    try {
      lus = JSON.parse(lus)
    } catch {
      lus = undefined
    }
  }
  const parFamille = new Map<string, string>()
  if (!isRecord(lus)) return parFamille
  for (const [cle, valeur] of Object.entries(lus)) {
    const ids = cle
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter(Boolean)
    const familles = ids.map((id) => {
      const famille = FAMILLES_GROW.find((f) => f.id === id)
      if (!famille) throw new Error(`famille inconnue : « ${id} »`)
      return famille
    })
    const constat = typeof valeur === 'string' ? valeur.trim() : ''
    if (new Set(familles.map((f) => f.groupe)).size > 1)
      throw new Error(`« ${cle} » : regroupe seulement des familles du même groupe`)
    for (const { id } of familles) parFamille.set(id, constat)
  }
  return parFamille
}

/** Vérifie que CHAQUE famille a reçu un constat, puis lève le verrou. Incomplet : LÈVE, rien ne change. */
export function enregistrerBilanGrow(
  fil: string | undefined,
  bilan: Record<string, unknown>
): BilanGrowRendu {
  const constats = constatsParFamille(bilan.constats)
  const retenu = typeof bilan.retenu === 'string' ? bilan.retenu.trim() : ''
  const vides = [
    ...FAMILLES_GROW.filter((f) => (constats.get(f.id) ?? '').length < CONSTAT_MIN).map(
      (f) => `${f.id} (${f.quoi})`
    ),
    ...(retenu.length < CONSTAT_MIN ? ['retenu (ce que tu crées, ou « aucun : … »)'] : [])
  ]
  if (vides.length) {
    throw new Error(
      `balayage incomplet — à regarder puis à dire en une phrase : ${vides.join(' ; ')}. ` +
        'Forme : « existe : <nom> », « manque : <quoi> » ou « rien : <pourquoi> »'
    )
  }
  if (fil) {
    leverLeVerrou(fil)
    // Un constat commun à plusieurs familles ne se lit qu'une fois dans le run.
    const famillesParRepere = new Map<string, string[]>()
    for (const { id } of FAMILLES_GROW) {
      const constat = constats.get(id) ?? ''
      if (/^existe\b/i.test(constat))
        famillesParRepere.set(constat, [...(famillesParRepere.get(constat) ?? []), id])
    }
    bilanParFil.set(fil, {
      retenu,
      existants: [...famillesParRepere].map(([constat, ids]) => `- ${ids.join(', ')} — ${constat}`)
    })
  }
  return {
    retenu,
    manques: FAMILLES_GROW.filter((f) => /^manque\b/i.test(constats.get(f.id) ?? '')).map(
      (f) => f.id
    )
  }
}

/**
 * Le balayage n'a rien créé : « aucun : … », et les tournures que les modèles écrivent vraiment
 * (« rien : … », « Grow : aucun manque observé »). Manquées, elles passaient pour un ajout à créer.
 */
export const AUCUN_AJOUT = /^(?:grow\s*:\s*)?(?:aucune?|rien)\b/i

/**
 * Ce qu'un run doit savoir du balayage. L'AJOUT : le run part d'une copie tirée d'un commit, un script ou
 * une skill que grow vient d'écrire dans le dossier du fil n'y est PAS. Ce qui EXISTE déjà : c'est le
 * résultat le plus fréquent, et le run le chercherait une seconde fois. Un « manque » non créé reste au
 * bilan : transmis, il passerait pour du travail demandé.
 */
export function ajoutGrowPourLeRun(fil: string, dossierDuFil: string): string {
  const bilan = bilanParFil.get(fil)
  if (!bilan) return ''
  const { retenu, existants } = bilan
  const rienDeCree = AUCUN_AJOUT.test(retenu)
  if (rienDeCree && !existants.length) return ''
  const ajout = rienDeCree
    ? `\n[BALAYAGE DE GROW, fait juste avant ce travail : rien n'a été créé]\n${retenu}`
    : `\n[AJOUT DE GROW, créé juste avant ce travail pour le servir]\n${retenu}\n` +
      `S'il s'agit d'un fichier, il est dans ${dossierDuFil}, pas dans ta copie : lis-le ou lance-le ` +
      'par son chemin complet, sans le recopier ni le recréer.'
  const repere = existants.length
    ? `\n[REPÉRÉ PAR GROW, déjà là : sers-t'en au lieu de le chercher ou de le recréer]\n${existants.join('\n')}`
    : ''
  return ajout + repere
}
