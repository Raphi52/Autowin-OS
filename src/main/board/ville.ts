/**
 * LES VILLES, tirées de la carte des besoins : une par projet (un dépôt ou un dossier de travail), ses demandes, les
 * miennes et celles des collègues. Un même projet porte un nom de dossier différent selon le poste ;
 * il est regroupé comme dans le filtre du Board, pour que les deux écrans parlent du même projet.
 */
import type { BoardDUnCollegue } from '../../shared/board-collegues'
import { cleDeLaDemande, type CarteDesBesoins } from '../../shared/carte-des-besoins'
import type { DemandeDeVille, VilleDuPoste } from '../../shared/ville'
import { messageSansSujetPropre } from '../brain/brain-titres-du-tour'
import {
  CLE_AUTRES,
  regrouperLesProjets
} from '../../renderer/src/components/board-projets-du-filtre'

/**
 * Une demande est ce qu'une personne a demandé. « [Reprise automatique] » ou le réveil d'un plan sont
 * écrits par l'app pour la finir : leurs fichiers et leur état reviennent à la demande qui précède.
 */
function rattacherLesRelances(demandes: readonly DemandeDeVille[]): DemandeDeVille[] {
  const parFil = new Map<string, DemandeDeVille>()
  const gardees: DemandeDeVille[] = []
  for (const d of demandes) {
    const fil = `${d.collegue ?? ''}/${d.conversationId}`
    const poursuivie = messageSansSujetPropre(d.titre) ? parFil.get(fil) : undefined
    if (!poursuivie) {
      const copie = { ...d }
      parFil.set(fil, copie)
      gardees.push(copie)
      continue
    }
    const connus = new Set(poursuivie.fichiers.map((f) => f.toLowerCase()))
    poursuivie.fichiers = [
      ...poursuivie.fichiers,
      ...d.fichiers.filter((f) => !connus.has(f.toLowerCase()))
    ]
    poursuivie.statut = d.statut
    poursuivie.dernierSigne = d.dernierSigne ?? d.debut ?? poursuivie.dernierSigne
    poursuivie.suites = [...(poursuivie.suites ?? []), d.cle]
  }
  return gardees
}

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
      ajouter(projet.libelle, {
        cle: `${d.conversationId}/${cleDeLaDemande(d)}`,
        conversationId: d.conversationId,
        titreDuFil: d.conversationTitre,
        titre: d.titre,
        statut: d.statut,
        ...(d.debut === undefined ? {} : { debut: d.debut }),
        ...(d.dernierSigne === undefined ? {} : { dernierSigne: d.dernierSigne }),
        personne: { cle: d.demandeur?.cle ?? 'moi', nom: d.demandeur?.nom ?? '' },
        fichiers: d.fichiers ?? []
      })
    }
  }
  for (const collegue of collegues)
    for (const postIt of collegue.postIts)
      for (const d of postIt.demandes) {
        const debut = d.date === undefined ? NaN : Date.parse(d.date)
        const dernierSigne = d.dernierSigne === undefined ? NaN : Date.parse(d.dernierSigne)
        ajouter(postIt.projet.libelle, {
          cle: `${collegue.poste}/${postIt.conversationId}/${cleDeLaDemande(d)}`,
          conversationId: postIt.conversationId,
          titreDuFil: postIt.titre,
          titre: d.titre,
          statut: d.statut,
          ...(Number.isFinite(debut) ? { debut } : {}),
          ...(Number.isFinite(dernierSigne) ? { dernierSigne } : {}),
          personne: { cle: `collegue:${collegue.poste.toLowerCase()}`, nom: collegue.nom },
          fichiers: d.fichiers ?? [],
          collegue: collegue.poste
        })
      }

  const derniere = (demandes: readonly DemandeDeVille[]): number => demandes.at(-1)?.debut ?? 0
  return {
    projets: [...projets]
      // Un projet où rien n'a été écrit n'a pas de ville ; ailleurs, une simple question compte aussi.
      .filter(([, { demandes }]) => demandes.some((d) => d.fichiers.length))
      .map(([cle, { nom, demandes }]) => ({
        cle,
        nom,
        demandes: rattacherLesRelances(demandes.sort((a, b) => (a.debut ?? 0) - (b.debut ?? 0)))
      }))
      .sort((a, b) => derniere(b.demandes) - derniere(a.demandes)),
    fils
  }
}
