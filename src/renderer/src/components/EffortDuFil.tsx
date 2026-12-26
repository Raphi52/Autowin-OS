import type { RefObject } from 'react'
import { texteFil } from './chat-view-outils'
import { effortLabel } from './model-effort-labels'
import {
  dansLeCatalogue,
  optionDuCatalogue,
  type OrchestratorModelOption,
  type RuntimeModel
} from './chat-view-model'
import { InfoDuFil } from './InfoDuFil'
import { JaugeEffort } from './JaugeEffort'
import type { OrchestratorModelSelectorHandle } from './OrchestratorModelSelector'

/**
 * L'EFFORT DANS LA BARRE DU HAUT, de mon fil comme de celui d'un collègue. Un clic sur l'info ouvre le
 * menu du modèle, son voisin, qui règle les deux ; un clic sur un cran change le niveau sans l'ouvrir.
 */
export function EffortDuFil({
  binding,
  models,
  selecteurRef,
  boutonRef,
  menuFerme,
  verrou,
  onChoisir,
  'data-testid': testid
}: {
  binding: { provider: string; model?: string; reasoningEffort?: string } | null
  models: readonly RuntimeModel[]
  selecteurRef: RefObject<OrchestratorModelSelectorHandle | null>
  /** Le même que `declencheurRef` du sélecteur. */
  boutonRef: RefObject<HTMLButtonElement | null>
  /** Le menu du modèle ne s'ouvre pas maintenant (`menuDuModeleFerme`). */
  menuFerme: boolean
  /** Pourquoi le niveau ne se change pas maintenant ; absent = réglable. */
  verrou?: string
  onChoisir: (option: OrchestratorModelOption) => void
  'data-testid': string
}): React.JSX.Element | null {
  const modele = dansLeCatalogue(binding, models)
  const niveaux = (modele?.reasoningEfforts ?? []).filter((niveau) => niveau !== 'none')
  const effort = binding?.reasoningEffort !== 'none' ? binding?.reasoningEffort : undefined
  if (!effort && niveaux.length === 0) return null
  const valeur = effort ? effortLabel(effort) : texteFil('entete.effortParDefaut')
  return (
    <InfoDuFil
      nom="effort"
      icone={['effort', '🔥']}
      etiquette={texteFil('entete.etiquette.effort')}
      cede={7}
      data-testid={testid}
    >
      <button
        ref={boutonRef}
        type="button"
        className="barre-fil-valeur"
        aria-haspopup="listbox"
        disabled={menuFerme}
        title={menuFerme ? verrou : texteFil('entete.effort.titre', { effort: valeur })}
        onClick={() => selecteurRef.current?.basculer()}
      >
        {valeur}
      </button>
      {modele && (
        <JaugeEffort
          efforts={niveaux}
          effort={effort}
          verrou={verrou}
          onChoisir={(niveau) =>
            onChoisir({ ...optionDuCatalogue(modele), reasoningEffort: niveau })
          }
        />
      )}
    </InfoDuFil>
  )
}
