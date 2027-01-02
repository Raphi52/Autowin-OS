/**
 * UN CONTRÔLE FINAL SERT À TOUS LES PLANS QUI L'ATTENDENT. Le 2027-01-02, cinq contrôles d'un même jeu visaient
 * chacun environ 150 fichiers de test, presque les mêmes, et plusieurs se faisaient couper à deux heures.
 *
 * Un seul contrôle joue à la fois par projet. Ceux qui arrivent pendant ce temps se réunissent et partent
 * ensemble dès qu'il finit, sur la branche telle qu'elle est alors : elle porte le travail de chacun. Ils ne se
 * joignent jamais à celui qui joue déjà : il est parti avant que leur travail n'y soit.
 */
export function controleCommun<Demande, Issue>(
  jouer: (demandes: readonly Demande[]) => Promise<Issue>
): (projet: string, demande: Demande) => Promise<Issue> {
  const enCours = new Map<string, Promise<unknown>>()
  const enAttente = new Map<string, { demandes: Demande[]; issue: Promise<Issue> }>()

  const lancer = (projet: string, demandes: readonly Demande[]): Promise<Issue> => {
    const issue = jouer(demandes)
    const fin = issue
      .catch(() => undefined)
      .then(() => {
        if (enCours.get(projet) === fin) enCours.delete(projet)
      })
    enCours.set(projet, fin)
    return issue
  }

  return (projet, demande) => {
    const groupe = enAttente.get(projet)
    if (groupe) {
      groupe.demandes.push(demande)
      return groupe.issue
    }
    const devant = enCours.get(projet)
    if (!devant) return lancer(projet, [demande])
    const demandes = [demande]
    const issue = devant.then(() => {
      enAttente.delete(projet)
      return lancer(projet, demandes)
    })
    enAttente.set(projet, { demandes, issue })
    return issue
  }
}
