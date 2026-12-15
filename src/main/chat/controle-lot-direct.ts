import type { AutoCloseReport, VerificationAvantPublication } from '../runs/run-autoclose'
import type { RunPilotChat } from './run-pilot-chat'

type Retour = Awaited<ReturnType<RunPilotChat>>

/** Un tour peut modifier le dépôt sans lancer de /build. La copie du fil ne suffit pas à
 * débloquer la suite. Il faut retrouver le travail et ses tests dans le dépôt commun. */
export async function controlerRetourDuLot(
  tour: Retour,
  publication: Promise<AutoCloseReport | undefined>,
  verifier: (chemins: readonly string[]) => Promise<VerificationAvantPublication>
): Promise<Retour> {
  if (!tour.ok || tour.cancelled || tour.echecOrchestration) return tour
  const anomalie = (raison: string): Retour => ({
    ...tour,
    orchestrationReussie: false,
    echecOrchestration: raison
  })
  try {
    const rapport = await publication
    if (!rapport) return tour
    const { project, exclus } = rapport
    if (project.status === 'failed') return anomalie(project.error)
    if (project.status === 'skipped' && project.reason !== 'no-changes')
      return anomalie(project.detail || project.reason)
    if (exclus?.length) return anomalie('Des fichiers du lot sont restés de côté.')
    if (project.status === 'skipped') return tour
    if (project.status === 'pushed' && project.mode === 'pr')
      return anomalie('La branche du lot attend encore sa fusion.')
    const preuve =
      rapport.verification ??
      (project.status === 'committed' && project.chemins?.length
        ? await verifier(project.chemins)
        : undefined)
    if (preuve?.statut === 'echec') return anomalie(preuve.detail)
    // Sans preuve ou en cas de test instable, le chef doit examiner le résultat.
    const prouve =
      preuve?.statut === 'vert' &&
      (preuve.testsJoues > 0 || preuve.suiteDuProjet === true) &&
      !preuve.sansTest?.length &&
      !preuve.instablesSousCharge?.length &&
      !preuve.dejaRouges?.length &&
      !preuve.rougesDAilleurs?.length
    return { ...tour, orchestrationReussie: prouve }
  } catch (e) {
    return anomalie(
      `Impossible de contrôler le travail réuni du lot — ${e instanceof Error ? e.message : String(e)}`
    )
  }
}
