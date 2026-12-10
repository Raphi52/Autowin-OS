/**
 * LA RANGÉE DE NOMS AU FEUTRE qui choisit UNE personne, ou « Tous » : celle de la Rivière du Board,
 * reprise telle quelle au-dessus de la recherche du chat pour y choisir un collègue. Chaque nom
 * porte la couleur de sa personne (`couleur-de-personne.ts`) ; quand une personne est choisie, les
 * autres noms sont rayés au crayon (`RiviereDuProjet.noms-crayon.css`). Un nom déjà choisi,
 * recliqué, revient à « Tous ».
 */
import type React from 'react'
// Les puces (`.riviere-puce`) et le feutre des noms vivent dans les feuilles de la Rivière : la vue
// Équipe les charge par ce composant, même quand le Board n'a jamais été ouvert.
import './RiviereDuProjet.css'
import './RiviereDuProjet.noms-crayon.css'

export interface PersonneEnPuce {
  cle: string
  nom: string
  /** La teinte de la personne : bord de sa puce, et fond une fois choisie. */
  couleur?: string
  /** L'infobulle ; à défaut, le nom. */
  titre?: string
  testid?: string
}

export function PucesDePersonnes({
  personnes,
  choisie,
  onChoisir,
  libelleTous,
  aria,
  testid,
  testidTous
}: {
  personnes: PersonneEnPuce[]
  /** La clé de la personne choisie ; `null` = « Tous ». */
  choisie: string | null
  onChoisir: (cle: string | null) => void
  libelleTous: string
  aria: string
  testid?: string
  testidTous?: string
}): React.JSX.Element {
  return (
    <span className="riviere-personnes" role="group" aria-label={aria} data-testid={testid}>
      <button
        type="button"
        className={`riviere-puce${choisie === null ? ' is-actif' : ''}`}
        aria-pressed={choisie === null}
        data-testid={testidTous}
        onClick={() => onChoisir(null)}
      >
        {libelleTous}
      </button>
      {personnes.map((p) => (
        <button
          key={p.cle}
          type="button"
          data-testid={p.testid}
          className={`riviere-puce${choisie === p.cle ? ' is-actif' : ''}`}
          style={{ '--riviere-personne': p.couleur } as React.CSSProperties}
          aria-pressed={choisie === p.cle}
          // Barré au crayon quand une AUTRE personne est choisie : sans choix,
          // tout le monde est affiché, donc personne n'est barré.
          data-barre={choisie !== null && choisie !== p.cle ? 'true' : undefined}
          title={p.titre ?? p.nom}
          onClick={() => onChoisir(choisie === p.cle ? null : p.cle)}
        >
          {p.nom}
        </button>
      ))}
    </span>
  )
}
