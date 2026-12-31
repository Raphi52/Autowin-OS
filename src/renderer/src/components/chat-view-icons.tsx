import { IconeGeste } from '../apparence/icones'

/** Icône « brancher » (fork) — deux nœuds reliés, monochrome via currentColor. */
export function ForkIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="branche" taille={14}>
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
        <circle cx="4" cy="3" r="1.8" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="4" cy="13" r="1.8" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="12" cy="6" r="1.8" stroke="currentColor" strokeWidth="1.3" />
        <path
          d="M4 4.8v6.4M4 8h4a2 2 0 0 0 2-2"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    </IconeGeste>
  )
}

/** Icône « modifier et relancer » — un crayon, monochrome via currentColor. */
export function EditIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="modifier" taille={14}>
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
        <path
          d="M10.8 2.7l2.5 2.5L5.6 12.9l-3.1.6.6-3.1 7.7-7.7z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
    </IconeGeste>
  )
}

/** Icône « revenir à ce tour » — une flèche qui repart en arrière, monochrome. */
export function RewindIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="revenir" taille={14}>
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
        <path
          d="M3.5 5.5h6a3.5 3.5 0 010 7H6M3.5 5.5L6 3M3.5 5.5L6 8"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </IconeGeste>
  )
}

/** Icône « copier » — deux feuillets superposés, monochrome via currentColor. */
export function CopyIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="copier" taille={14}>
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
        <rect
          x="5.4"
          y="5.4"
          width="8.2"
          height="8.2"
          rx="1.6"
          stroke="currentColor"
          strokeWidth="1.3"
        />
        <path
          d="M10.6 5.4V4a1.6 1.6 0 0 0-1.6-1.6H4A1.6 1.6 0 0 0 2.4 4v5a1.6 1.6 0 0 0 1.6 1.6h1.4"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    </IconeGeste>
  )
}

/** Icône « copié » — une coche, monochrome via currentColor. */
export function CheckIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="valider" taille={14}>
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
        <path
          d="M3 8.6 6.3 12 13 4.6"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </IconeGeste>
  )
}

/*
 * Icone « volet de details » — un cadre dont la colonne DROITE est detachee, exactement ce que le
 * bouton fait : ouvrir le panneau de droite (runs, etapes, RUN.md).
 *
 * Pourquoi elle existe : ce bouton portait `ForkIcon`, la MEME icone que le nom de branche affiche
 * deux centimetres a sa gauche dans la meme barre. Deux actions sans rapport partageaient donc le
 * meme symbole, et aucune des deux ne se lisait.
 */
export function PanelIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="details" taille={14}>
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
        <rect
          x="1.7"
          y="2.7"
          width="12.6"
          height="10.6"
          rx="1.8"
          stroke="currentColor"
          strokeWidth="1.3"
        />
        <path d="M10 2.7v10.6" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    </IconeGeste>
  )
}

/** Icône « inspecter » (loupe), monochrome via currentColor. */
export function InspectIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="chercher" taille={14}>
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.3" />
        <path d="M10.2 10.2 14 14" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    </IconeGeste>
  )
}

export function WorkflowCloseIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="fermer" taille={14}>
      <svg className="workflow-action-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="m4.2 4.2 7.6 7.6m0-7.6-7.6 7.6"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    </IconeGeste>
  )
}

export function RunTrashIcon(): React.JSX.Element {
  return (
    <IconeGeste nom="corbeille" taille={14}>
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M3.5 4.5h9M6 4.5V3.2h4v1.3m-5.5 0 .6 8.3h5.8l.6-8.3M6.7 6.5v4.2m2.6-4.2v4.2"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </IconeGeste>
  )
}
