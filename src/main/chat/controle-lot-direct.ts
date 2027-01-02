import type { RougeALEntree } from '../../shared/plan-de-lots-contrats'
import type { AutoCloseReport, VerificationAvantPublication } from '../runs/run-autoclose'
import type { CommitsDuLot } from './commits-du-lot'
import type { RunPilotChat } from './run-pilot-chat'

type Retour = Awaited<ReturnType<RunPilotChat>>

/** Le rouge se lit dans le motif typé du refus, jamais dans son texte. */
function rougeDuRefus(
  refus: Extract<AutoCloseReport['project'], { status: 'skipped' }>
): RougeALEntree | undefined {
  const { reason, obstacles, detail = '' } = refus
  if (reason === 'tests-rouges')
    return { controle: reason, noms: obstacles?.testsEnEchec ?? [], detail }
  if (reason === 'typage-rouge')
    return { controle: reason, noms: obstacles?.erreursDeTypage ?? [], detail }
  return undefined
}

/** Un tour peut modifier le dépôt sans lancer de /build. La copie du fil ne suffit pas à
 * débloquer la suite. Il faut retrouver le travail et ses tests dans le dépôt commun.
 *
 * `lireCommits` : ce que l'agent a commité lui-même, lu par git (`commits-du-lot.ts`). Un commit resté hors de la
 * branche publiée est un échec ; publiés, ils ne valent preuve que par les tests de leurs fichiers, joués ici.
 * Absent quand l'app n'a pas à publier (réglage éteint, envoi interdit) : le chef examine, comme avant. */
export async function controlerRetourDuLot(
  tour: Retour,
  publication: Promise<AutoCloseReport | undefined>,
  verifier: (chemins: readonly string[]) => Promise<VerificationAvantPublication>,
  lireCommits?: () => Promise<CommitsDuLot>
): Promise<Retour> {
  if (!tour.ok || tour.cancelled || tour.echecOrchestration) return tour
  const anomalie = (raison: string, rougeALEntree?: RougeALEntree): Retour => ({
    ...tour,
    orchestrationReussie: false,
    echecOrchestration: raison,
    ...(rougeALEntree ? { rougeALEntree } : {})
  })
  try {
    const rapport = await publication
    const envoyeEnDirect = rapport?.project.status === 'pushed' && rapport.project.mode !== 'pr'
    if (rapport) {
      const { project, exclus } = rapport
      if (project.status === 'failed') return anomalie(project.error)
      const deCote = exclus?.length
        ? `Des fichiers du lot sont restés de côté : ${exclus.map((e) => e.path).join(', ')}`
        : undefined
      if (project.status === 'skipped' && project.reason !== 'no-changes')
        return anomalie(project.detail || deCote || project.reason, rougeDuRefus(project))
      if (deCote) return anomalie(deCote)
      if (project.status === 'pushed' && project.mode === 'pr')
        return anomalie('La branche du lot attend encore sa fusion.')
    }
    const rienALApp = !rapport || rapport.project.status === 'skipped'
    // Un run déjà validé a son propre passage dans la base ; une copie réunie par l'app, ses propres contrôles.
    const commits =
      envoyeEnDirect || (rienALApp && !tour.orchestrationReussie)
        ? await lireCommits?.()
        : undefined
    if (commits?.nonPublies.length)
      return anomalie(`Un commit du lot n’est pas publié : ${commits.nonPublies.join(' ; ')}`)
    // Le seul commit d'un envoi direct est celui de l'app, déjà contrôlé ; un de plus vient de l'agent.
    const deLAgent =
      commits && commits.publies.length > (envoyeEnDirect ? 1 : 0) ? commits : undefined
    if (rienALApp && !deLAgent) return tour
    // Publiés, mais rien ici ne peut les tester tels quels : le chef doit examiner le résultat.
    if (deLAgent && !(deLAgent.controlables && deLAgent.fichiers.length))
      return { ...tour, orchestrationReussie: false }
    const project = rapport?.project
    const preuve = deLAgent
      ? await verifier(deLAgent.fichiers)
      : (rapport?.verification ??
        (project?.status === 'committed' && project.chemins?.length
          ? await verifier(project.chemins)
          : undefined))
    if (preuve?.statut === 'echec')
      return anomalie(preuve.detail, {
        controle: 'tests-rouges',
        noms: preuve.testsEnEchec,
        detail: preuve.detail
      })
    // Sans preuve ou en cas de test instable, le chef doit examiner le résultat.
    // Un fichier que la suite de fin de plan jugera est nommé et noté : il ne vaut pas un réveil.
    const reportes = preuve && 'aLaSuiteComplete' in preuve ? preuve.aLaSuiteComplete : undefined
    const toutEstCouvert =
      preuve && 'sansTest' in preuve
        ? (preuve.sansTest ?? []).every((f) => reportes?.includes(f))
        : true
    const prouve =
      toutEstCouvert &&
      ((preuve?.statut === 'vert' &&
        (preuve.testsJoues > 0 || preuve.suiteDuProjet === true) &&
        !preuve.instablesSousCharge?.length &&
        !preuve.dejaRouges?.length &&
        !preuve.rougesDAilleurs?.length) ||
        (preuve?.statut === 'sans-objet' && Boolean(reportes?.length)))
    return { ...tour, orchestrationReussie: prouve }
  } catch (e) {
    return anomalie(
      `Impossible de contrôler le travail réuni du lot — ${e instanceof Error ? e.message : String(e)}`
    )
  }
}
