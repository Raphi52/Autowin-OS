/**
 * ÉTAPES DU TOUR — le format de ligne partagé entre le processus principal qui l'ÉCRIT
 * (`main/providers/claude-etapes.ts`, à chaque appel TaskCreate / TaskUpdate / TaskList du CLI)
 * et le fil qui le RELIT pour dessiner le bloc « Étapes » (2026-10-17 : « un bloc
 * avec les étapes de la task et leur progression, ils ont mis ça dans claude.exe »).
 *
 * Une ligne = un CHANGEMENT d'une étape : `Étape #<id> <état> · <sujet>`. Le journal des actions
 * (`actionsLog`) les garde dans l'ordre et survit au rechargement ; la liste se reconstruit en les
 * rejouant. Lisible telle quelle là où un statut brut s'affiche.
 */
export type StatutEtape = 'pending' | 'in_progress' | 'completed' | 'deleted'

const ETAT_LISIBLE: Record<StatutEtape, string> = {
  pending: 'à faire',
  in_progress: 'en cours',
  completed: 'terminée',
  deleted: 'supprimée'
}

const STATUT_DU_MOT = new Map(
  (Object.entries(ETAT_LISIBLE) as Array<[StatutEtape, string]>).map(([s, mot]) => [mot, s])
)

/** Sujet borné pour que la ligne entière tienne dans les 300 caractères d'une ligne du journal. */
const SUJET_MAX = 200

const LIGNE = /^Étape #(\S+) (à faire|en cours|terminée|supprimée)(?: · (.*))?$/

export function ligneDEtape(id: string, statut: StatutEtape, sujet: string): string {
  const propre = sujet.replace(/\s+/g, ' ').trim()
  const coupe = propre.length > SUJET_MAX ? `${propre.slice(0, SUJET_MAX - 1)}…` : propre
  return `Étape #${id} ${ETAT_LISIBLE[statut]}${coupe ? ` · ${coupe}` : ''}`
}

export function estLigneDEtape(ligne: string): boolean {
  return LIGNE.test(ligne)
}

/**
 * Une étape tenue par l'agent d'un run, DATÉE à la réception : le bloc Orchestration affiche la durée
 * de chacune. `debut` et `fin` en millisecondes, absents tant que le passage n'a pas été vu.
 */
export type EtapeDatee = Etape & { debut?: number; fin?: number }

/**
 * La note d'un agent de run, si elle annonce une étape. Plusieurs agents en parallèle signent leurs
 * notes (« opus · Étape #1 … ») et numérotent chacun depuis 1 : la signature entre dans l'identifiant.
 */
const NOTE_D_ETAPE =
  /^(?:(.{1,120}?) · )?(Étape #\S+ (?:à faire|en cours|terminée|supprimée)(?: · .*)?)$/

export function ligneDEtapeDUneNote(note: string): { agent: string; ligne: string } | null {
  const m = NOTE_D_ETAPE.exec(note)
  return m ? { agent: m[1] ?? '', ligne: m[2]! } : null
}

/**
 * La liste après une note d'étape ; rend la liste REÇUE telle quelle si rien ne change.
 * Un numéro TERMINÉ qui revient « à faire » sous un autre titre est une nouvelle liste (une
 * réparation repart d'une session neuve, numérotée depuis 1) : l'ancienne de cet agent s'efface.
 */
export function avancerLesEtapes(
  etapes: readonly EtapeDatee[],
  note: string,
  maintenant: number
): readonly EtapeDatee[] {
  const lue = ligneDEtapeDUneNote(note)
  const m = lue && LIGNE.exec(lue.ligne)
  if (!lue || !m) return etapes
  const prefixe = lue.agent ? `${lue.agent}:` : ''
  const id = prefixe + m[1]!
  const statut = STATUT_DU_MOT.get(m[2]!)!
  const avant = etapes.find((e) => e.id === id)
  if (statut === 'deleted') return avant ? etapes.filter((e) => e !== avant) : etapes
  const sujet = (m[3] ?? '').trim() || avant?.sujet || ''
  if (avant && avant.statut === statut && avant.sujet === sujet) return etapes
  const neuve = avant?.statut === 'completed' && statut === 'pending' && avant.sujet !== sujet
  const garde = neuve
    ? etapes.filter((e) => (prefixe ? !e.id.startsWith(prefixe) : e.id.includes(':')))
    : etapes
  const ancienne = neuve ? undefined : avant
  const debut = statut === 'in_progress' ? (ancienne?.debut ?? maintenant) : ancienne?.debut
  const apres: EtapeDatee = {
    id,
    sujet,
    statut,
    ...(debut === undefined ? {} : { debut }),
    ...(statut === 'completed' && debut !== undefined ? { fin: maintenant } : {})
  }
  return ancienne ? garde.map((e) => (e === ancienne ? apres : e)) : [...garde, apres]
}

/** Une ligne d'étape lue : son identifiant et son nouvel état ; `null` pour toute autre ligne. */
export function lireLigneDEtape(ligne: string): { id: string; statut: StatutEtape } | null {
  const m = LIGNE.exec(ligne)
  return m ? { id: m[1]!, statut: STATUT_DU_MOT.get(m[2]!)! } : null
}

export type Etape = { id: string; sujet: string; statut: Exclude<StatutEtape, 'deleted'> }

/**
 * La liste à l'instant de la DERNIÈRE ligne : chaque ligne met à jour son étape, une étape garde
 * sa place de première apparition, une étape supprimée sort de la liste. Une ligne sans sujet
 * (étape d'un tour précédent dont le titre est inconnu) garde le sujet déjà connu.
 */
export function etapesDuJournal(lignes: readonly string[] | undefined): Etape[] {
  const parId = new Map<string, Etape>()
  for (const ligne of lignes ?? []) {
    const m = LIGNE.exec(ligne)
    if (!m) continue
    const id = m[1]!
    const statut = STATUT_DU_MOT.get(m[2]!)!
    if (statut === 'deleted') {
      parId.delete(id)
      continue
    }
    const sujet = (m[3] ?? '').trim() || parId.get(id)?.sujet || ''
    const avant = parId.get(id)
    if (avant) {
      avant.statut = statut
      avant.sujet = sujet
    } else parId.set(id, { id, sujet, statut })
  }
  return [...parId.values()]
}
