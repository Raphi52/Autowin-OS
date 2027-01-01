import { useMemo, useState } from 'react'
import { Glyphe, IconeGeste } from '../apparence/icones'
import type { CoupureParLimiteDeModele } from '../../../shared/reprise-quota'
import {
  buildOrchestratorModelGroups,
  type OrchestratorModelOption,
  type RuntimeModel
} from './chat-view-model'
import { heureCourteDeReprise, texteDeLaReprise, texteFil } from './chat-view-outils'
import type { Conv } from './chat-view-types'

/** Ce qui part au clic : des fils tels quels, et des fils à faire passer sur un autre modèle. */
export interface RepriseDemandee {
  ids: string[]
  surUnAutreModele: { ids: string[]; option: OrchestratorModelOption }[]
}

const cleDuModele = (option: OrchestratorModelOption): string =>
  `${option.provider}:${option.model}`

/** Les modèles proposés à la place de celui qui a refusé, qui refuserait encore. */
function autresModeles(models: RuntimeModel[], modele: string): OrchestratorModelOption[] {
  const bloque = modele.toLowerCase()
  return buildOrchestratorModelGroups(models)
    .groups.flatMap((groupe) => groupe.options)
    .filter(
      (option) =>
        !option.model.toLowerCase().includes(bloque) && !option.label.toLowerCase().includes(bloque)
    )
}

/**
 * LES FILS COUPÉS PAR LE QUOTA, dans un bouton compté à côté du « + ». Fermé, il ne prend aucune ligne
 * de la colonne ; ouvert, il liste les fils à cocher. Le parent ne le monte que s'il y a un fil coupé.
 *
 * Coché d'office : ce qui repartirait seul. Un fil « à la main » a une raison d'attendre (plan de
 * lots, conversation inactive…) : il se coche, sauf s'il n'y a que ceux-là, où décocher va plus vite.
 *
 * Un fil arrêté par la limite d'UN modèle ne se coche qu'une fois un autre modèle choisi : repris sur
 * le même, il retomberait sur le même refus, et le modèle du fil change pour de bon.
 */
export function PastilleReprise({
  coupees,
  coupuresParModele,
  convs,
  models,
  onReprendre,
  onRetirer
}: {
  coupees: Conv[]
  coupuresParModele: CoupureParLimiteDeModele[]
  /** Toutes les conversations : une coupure par modèle ne porte que des identifiants. */
  convs: Conv[]
  models: RuntimeModel[]
  onReprendre: (demande: RepriseDemandee) => void
  /** Ne plus proposer ces fils pour cette coupure ; rien ne change dans les fils. */
  onRetirer: (ids: string[]) => void
}): React.JSX.Element {
  const [ouvert, setOuvert] = useState(false)
  const [gestes, setGestes] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [choix, setChoix] = useState<Readonly<Record<string, string>>>({})
  const limites = useMemo(
    () => coupuresParModele.map((c) => ({ ...c, options: autresModeles(models, c.modele) })),
    [coupuresParModele, models]
  )
  const total = coupees.length + limites.reduce((n, { ids }) => n + ids.length, 0)

  const repartentSeuls = coupees.filter(
    ({ repriseQuota }) => !repriseQuota || repriseQuota.etat === 'attente'
  )
  const dOffice = new Set((repartentSeuls.length > 0 ? repartentSeuls : coupees).map((c) => c.id))
  const estCoche = (id: string): boolean => gestes.get(id) ?? dOffice.has(id)
  const idsCoches = coupees.map((c) => c.id).filter(estCoche)
  const surUnAutreModele = limites.flatMap(({ modele, ids, options }) => {
    const option = options.find((o) => cleDuModele(o) === choix[modele])
    const retenus = ids.filter((id) => gestes.get(id) ?? true)
    return option && retenus.length > 0 ? [{ ids: retenus, option }] : []
  })
  const n = idsCoches.length + surUnAutreModele.reduce((s, { ids }) => s + ids.length, 0)

  function retirer(id: string): void {
    // Les coches d'office dépendent des autres lignes : figées, sinon ce retrait en cocherait.
    setGestes(
      (avant) => new Map([...coupees.map((c) => [c.id, estCoche(c.id)] as const), ...avant])
    )
    onRetirer([id])
  }

  const ligne = (
    id: string,
    titre: string,
    coche: boolean,
    droite: string,
    aide: string,
    bloque = false
  ): React.JSX.Element => (
    <div key={id} className="conv-reprise-ligne">
      <label className="conv-reprise-fil" title={aide} data-testid="conv-reprise-fil">
        <input
          type="checkbox"
          checked={coche}
          disabled={bloque}
          onChange={(event) => {
            const valeur = event.target.checked
            setGestes((avant) => new Map(avant).set(id, valeur))
          }}
        />
        <span className="conv-reprise-titre">{titre}</span>
        <span className="conv-reprise-heure">{droite}</span>
      </label>
      <button
        type="button"
        className="conv-reprise-retirer"
        data-testid="conv-reprise-retirer"
        aria-label={texteFil('quota.retirer.libelle', { titre })}
        title={texteFil('quota.retirer.aide')}
        onClick={() => retirer(id)}
      >
        <Glyphe>×</Glyphe>
      </button>
    </div>
  )

  return (
    <>
      <button
        type="button"
        className="conv-reprise-pastille"
        data-testid="conv-reprise-pastille"
        aria-expanded={ouvert}
        aria-label={texteFil('quota.pastille', { n: total })}
        title={texteFil('quota.pastille', { n: total })}
        onClick={() => setOuvert(!ouvert)}
      >
        <IconeGeste nom="attendre" taille={12}>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M5.5 4v8M10.5 4v8" />
          </svg>
        </IconeGeste>
        {total}
      </button>
      {ouvert && (
        <div
          className="conv-reprise-panneau"
          data-testid="conv-reprise-panneau"
          role="group"
          aria-label={texteFil('quota.panneau')}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOuvert(false)
          }}
        >
          <div className="conv-reprise-tete">
            <b>{texteFil('quota.panneau')}</b>
            <button
              type="button"
              data-testid="conv-reprise-fermer"
              aria-label={texteFil('quota.fermer')}
              title={texteFil('quota.fermer')}
              onClick={() => setOuvert(false)}
            >
              {/* Un chevron, pas une croix : celle des lignes juste dessous retire de la liste. */}
              <IconeGeste nom="deplier" tours={2} taille={13}>
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="M4 10l4-4 4 4" />
                </svg>
              </IconeGeste>
            </button>
          </div>
          <div className="conv-reprise-fils">
            {coupees.map((c) =>
              ligne(
                c.id,
                c.title,
                estCoche(c.id),
                heureCourteDeReprise(c.repriseQuota),
                c.repriseQuota ? `${c.title} — ${texteDeLaReprise(c.repriseQuota)}` : c.title
              )
            )}
            {limites.map(({ modele, ids, options }) => {
              const choisi = options.some((o) => cleDuModele(o) === choix[modele])
              return (
                <div key={modele} className="conv-reprise-modele" data-testid="conv-reprise-modele">
                  {ids.map((id) => {
                    const titre = convs.find((c) => c.id === id)?.title ?? id
                    return ligne(
                      id,
                      titre,
                      choisi && (gestes.get(id) ?? true),
                      modele,
                      `${titre} — ${texteFil('quota.limiteModele', { modele })}`,
                      !choisi
                    )
                  })}
                  <select
                    className="conv-reprise-modele-choix"
                    data-testid="conv-reprise-modele-choix"
                    aria-label={texteFil('quota.limiteModele.choisir.libelle', { modele })}
                    title={texteFil('quota.limiteModele.titre')}
                    value={choix[modele] ?? ''}
                    onChange={(event) => {
                      const valeur = event.target.value
                      setChoix((avant) => ({ ...avant, [modele]: valeur }))
                    }}
                  >
                    <option value="">{texteFil('quota.limiteModele.choisir', { modele })}</option>
                    {options.map((option) => (
                      <option key={cleDuModele(option)} value={cleDuModele(option)}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              )
            })}
          </div>
          <button
            type="button"
            className="conv-reprise-bouton"
            data-testid="conv-reprise-bouton"
            disabled={n === 0}
            onClick={() => {
              setOuvert(false)
              setGestes(new Map())
              onReprendre({ ids: idsCoches, surUnAutreModele })
            }}
          >
            {n === 0
              ? texteFil('quota.reprendre.aucune')
              : texteFil(n > 1 ? 'quota.reprendre.plusieurs' : 'quota.reprendre.une', { n })}
          </button>
          <button
            type="button"
            className="conv-reprise-tout-retirer"
            data-testid="conv-reprise-tout-retirer"
            title={texteFil('quota.retirer.aide')}
            onClick={() =>
              onRetirer([...coupees.map((c) => c.id), ...limites.flatMap(({ ids }) => ids)])
            }
          >
            {texteFil('quota.retirer.tout')}
          </button>
        </div>
      )}
    </>
  )
}
