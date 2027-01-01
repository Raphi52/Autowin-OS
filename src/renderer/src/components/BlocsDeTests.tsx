import { useState } from 'react'
import { Glyphe } from '../apparence/icones'
import type { BlocDeTests } from '../../../shared/blocs-de-tests'
import { useTextesBoardEtMaintenance } from '../textes-ecrans/board-et-maintenance'
import { Spinner } from './Spinner'
import type { VerdictDeBloc } from './verdicts-de-blocs'

/** Le découpage de la suite d'un projet : chaque bloc se déplie sur ses fichiers et se lance seul. */
export function BlocsDeTests({
  blocs,
  erreur,
  filtre,
  verdicts,
  enCours,
  occupe,
  onLancer,
  onRelire
}: {
  /** `undefined` : la liste est en train d'être lue. */
  blocs: BlocDeTests[] | undefined
  erreur?: string
  filtre: string
  verdicts: Record<string, VerdictDeBloc>
  /** Identifiant du bloc en train de tourner. */
  enCours: string
  /** Un lancement, quel qu'il soit, est en cours. */
  occupe: boolean
  onLancer: (bloc: BlocDeTests) => void
  onRelire: () => void
}): React.JSX.Element {
  const { t } = useTextesBoardEtMaintenance()
  const [ouverts, setOuverts] = useState<Record<string, boolean>>({})
  const motif = filtre.trim().replace(/\\/g, '/').toLowerCase()
  const visibles = (blocs ?? []).filter(
    (b) => !motif || b.fichiers.some((f) => f.toLowerCase().includes(motif))
  )
  const lecture = !blocs && !erreur

  return (
    <section className="tests-blocs" data-testid="tests-blocs" aria-label={t('maint.blocs')}>
      <div className="tests-blocs-tete">
        <span>
          {t('maint.blocs')}
          {blocs && ` · ${visibles.length}`}
        </span>
        <button
          type="button"
          data-testid="tests-blocs-relire"
          disabled={lecture}
          title={t('maint.blocs.relire')}
          aria-label={t('maint.blocs.relire')}
          onClick={onRelire}
        >
          ⟲
        </button>
      </div>
      {lecture && (
        <p className="tests-empty">
          <Spinner /> {t('maint.blocs.lecture')}
        </p>
      )}
      {erreur && <p className="tests-blocs-erreur">{erreur}</p>}
      {blocs && visibles.length === 0 && <p className="tests-empty">{t('maint.blocs.aucun')}</p>}
      <ul>
        {visibles.map((bloc) => {
          const verdict = verdicts[bloc.id]
          const ouvert = ouverts[bloc.id] === true
          const nom = bloc.partie
            ? `${bloc.dossier} (${bloc.partie.n}/${bloc.partie.total})`
            : bloc.dossier
          return (
            <li key={bloc.id} data-testid="tests-bloc" data-bloc={bloc.id}>
              <div className="tests-bloc-ligne">
                <button
                  type="button"
                  className="tests-bloc-nom"
                  data-testid="tests-bloc-ouvrir"
                  aria-expanded={ouvert}
                  onClick={() => setOuverts((p) => ({ ...p, [bloc.id]: !ouvert }))}
                >
                  <span aria-hidden="true">
                    <Glyphe>{ouvert ? '▾' : '▸'}</Glyphe>
                  </span>
                  <span>
                    {nom}
                    <small>
                      {t('maint.blocs.fichiers', { n: bloc.fichiers.length })}
                      {verdict && (
                        <span
                          data-testid="tests-bloc-verdict"
                          className={verdict.ok ? 'est-vert' : 'est-rouge'}
                          title={new Date(verdict.quand).toLocaleString()}
                        >
                          <Glyphe>
                            {verdict.ok
                              ? `✓ ${verdict.passes}`
                              : verdict.echecs > 0
                                ? `✕ ${t('maint.echecs', { n: verdict.echecs })}`
                                : `✕ ${t('maint.blocs.sansRapport')}`}
                          </Glyphe>
                        </span>
                      )}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="tests-bloc-lancer"
                  data-testid="tests-bloc-lancer"
                  disabled={occupe}
                  aria-label={t('maint.blocs.lancerNom', { nom })}
                  onClick={() => onLancer(bloc)}
                >
                  {enCours === bloc.id ? <Spinner /> : t('maint.blocs.lancer')}
                </button>
              </div>
              {ouvert && (
                <ul className="tests-bloc-fichiers">
                  {bloc.fichiers.map((f) => (
                    <li key={f} title={f}>
                      {bloc.dossier !== '.' ? f.slice(bloc.dossier.length + 1) : f}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
