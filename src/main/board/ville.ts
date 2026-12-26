/**
 * LES VILLES, tirées de la carte des besoins : une par projet (un dépôt ou un dossier de travail), les demandes qui ont écrit des fichiers, les
 * miennes et celles des collègues. Un même projet porte un nom de dossier différent selon le poste ;
 * il est regroupé comme dans le filtre du Board, pour que les deux écrans parlent du même projet.
 */
import type { BoardDUnCollegue } from '../../shared/board-collegues'
import { cleDeLaDemande, type CarteDesBesoins } from '../../shared/carte-des-besoins'
import type { DemandeDeVille, VilleDuPoste } from '../../shared/ville'
import {
  CLE_AUTRES,
  regrouperLesProjets
} from '../../renderer/src/components/board-projets-du-filtre'

export function villeDuPoste(
  carte: CarteDesBesoins,
  collegues: readonly BoardDUnCollegue[] = []
): VilleDuPoste {
  const groupes = regrouperLesProjets(
    [
      ...carte.projets.map((p) => ({ libelle: p.libelle, demandes: p.demandes.length })),
      ...collegues.flatMap((c) =>
        c.postIts.map((p) => ({ libelle: p.projet.libelle, demandes: p.demandes.length }))
      )
    ],
    '…'
  )
  const projets = new Map<string, { nom: string; demandes: DemandeDeVille[] }>()
  const ajouter = (libelle: string, demande: DemandeDeVille): void => {
    const groupe = groupes.get(libelle) ?? { cle: libelle, nom: libelle }
    // Les dossiers d'essai regroupés faute de projet ne sont ni un dépôt ni un dossier de travail.
    if (groupe.cle === CLE_AUTRES) return
    const projet = projets.get(groupe.cle)
    if (projet) projet.demandes.push(demande)
    else projets.set(groupe.cle, { nom: groupe.nom, demandes: [demande] })
  }

  const fils: VilleDuPoste['fils'] = {}
  for (const projet of carte.projets) {
    if (projet.nature !== 'dossier') continue
    for (const d of projet.demandes) {
      fils[d.conversationId] ??= {
        projet: groupes.get(projet.libelle)?.cle ?? projet.libelle,
        dossier: projet.cle,
        titre: d.conversationTitre
      }
      if (!d.fichiers?.length) continue
      ajouter(projet.libelle, {
        cle: `${d.conversationId}/${cleDeLaDemande(d)}`,
        conversationId: d.conversationId,
        titreDuFil: d.conversationTitre,
        titre: d.titre,
        statut: d.statut,
        ...(d.debut === undefined ? {} : { debut: d.debut }),
        personne: { cle: d.demandeur?.cle ?? 'moi', nom: d.demandeur?.nom ?? '' },
        fichiers: d.fichiers
      })
    }
  }
  for (const collegue of collegues)
    for (const postIt of collegue.postIts)
      for (const d of postIt.demandes) {
        if (!d.fichiers?.length) continue
        const debut = d.date === undefined ? NaN : Date.parse(d.date)
        ajouter(postIt.projet.libelle, {
          cle: `${collegue.poste}/${postIt.conversationId}/${cleDeLaDemande(d)}`,
          conversationId: postIt.conversationId,
          titreDuFil: postIt.titre,
          titre: d.titre,
          statut: d.statut,
          ...(Number.isFinite(debut) ? { debut } : {}),
          personne: { cle: `collegue:${collegue.poste.toLowerCase()}`, nom: collegue.nom },
          fichiers: d.fichiers,
          collegue: collegue.poste
        })
      }

  const derniere = (demandes: readonly DemandeDeVille[]): number => demandes.at(-1)?.debut ?? 0
  return {
    projets: [...projets]
      .map(([cle, { nom, demandes }]) => ({
        cle,
        nom,
        demandes: demandes.sort((a, b) => (a.debut ?? 0) - (b.debut ?? 0))
      }))
      .sort((a, b) => derniere(b.demandes) - derniere(a.demandes)),
    fils
  }
}
