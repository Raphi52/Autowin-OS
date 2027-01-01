/**
 * BLOC DE DONNEES DESSINE PAR L'APP (2026-10-22) — le pendant affichage de
 * `src/shared/blocs-donnees.ts`.
 *
 * Le modele n'envoie qu'un JSON (```aw-tableau, ```aw-comparaison, ```aw-etapes) ; ce composant en
 * fait la mise en page avec les classes et les jetons du theme choisi. Aucun HTML du modele n'entre
 * ici : React echappe chaque texte, il n'y a donc rien a filtrer.
 *
 * Direction visuelle reprise des pages html-render (choix utilisateur « transparence totale ») :
 * aucun panneau ni fond opaque, des filets fins, l'or pour les accents.
 */
import { useRef } from 'react'
import { Glyphe } from '../apparence/icones'
import type {
  BlocDonnees as Donnees,
  CelluleDonnee,
  StatutEtape
} from '../../../shared/blocs-donnees'
import {
  useTextesArtefactsEtBandeaux,
  type CleArtefactsEtBandeaux
} from '../textes-ecrans/artefacts-et-bandeaux'
import { useAjusterALaLargeur } from './ajuster-a-la-largeur'
import './BlocDonnees.css'

const classeDuTon = (cellule: CelluleDonnee): string | undefined =>
  cellule.ton ? `md-donnees__ton--${cellule.ton}` : undefined

/** `**gras**` ou `` `code` `` sur une seule ligne ; une étoile seule reste du texte. */
const MARQUE_EN_LIGNE = /(\*\*[^*\n]+?\*\*|`[^`\n]+`)/

/**
 * GRAS ET CODE DANS LES TEXTES DU BLOC (2026-11-05). La consigne du chat exige un mot en
 * gras par ligne ; le modèle l'écrit donc aussi dans ses cellules, qui montraient « **…** » et les
 * accents graves bruts (capture de l'utilisateur). Seules ces deux marques sont lues : le reste
 * reste du texte, échappé par React comme avant.
 */
function EnLigne({ texte }: { texte: string }): React.JSX.Element {
  return (
    <>
      {texte
        .split(MARQUE_EN_LIGNE)
        .map((morceau, rang) =>
          rang % 2 === 0 ? (
            morceau
          ) : morceau.startsWith('**') ? (
            <b key={rang}>{morceau.slice(2, -2)}</b>
          ) : (
            <code key={rang}>{morceau.slice(1, -1)}</code>
          )
        )}
    </>
  )
}

// Le libellé est une clé de la table de textes, traduite au rendu.
const STATUTS: Record<StatutEtape, { glyphe: string; libelle: CleArtefactsEtBandeaux }> = {
  fait: { glyphe: '✓', libelle: 'donnees.statut.fait' },
  'en-cours': { glyphe: '●', libelle: 'donnees.statut.enCours' },
  'a-faire': { glyphe: '○', libelle: 'donnees.statut.aFaire' },
  echec: { glyphe: '✕', libelle: 'donnees.statut.echec' }
}

function Tableau({
  donnees,
  source
}: {
  donnees: Extract<Donnees, { forme: 'aw-tableau' }>
  source: string
}): React.JSX.Element {
  // Meme regle que les tableaux Markdown du fil : trop large, il est reduit, jamais mis a defiler.
  const ref = useRef<HTMLDivElement>(null)
  useAjusterALaLargeur(ref, source)
  return (
    <>
      <div ref={ref} className="md-table-wrap">
        <table className="md-table">
          <thead>
            <tr>
              {donnees.colonnes.map((colonne, rang) => (
                <th key={rang}>{colonne}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {donnees.lignes.map((ligne, rang) => (
              <tr key={rang}>
                {ligne.map((cellule, col) => (
                  <td key={col} className={classeDuTon(cellule)}>
                    <EnLigne texte={cellule.texte} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {donnees.note ? (
        <div className="md-donnees__note">
          <EnLigne texte={donnees.note} />
        </div>
      ) : null}
    </>
  )
}

function Comparaison({
  donnees
}: {
  donnees: Extract<Donnees, { forme: 'aw-comparaison' }>
}): React.JSX.Element {
  const { t } = useTextesArtefactsEtBandeaux()
  return (
    <div className="md-donnees__options">
      {donnees.options.map((option, rang) => (
        <section
          key={rang}
          className="md-donnees__option"
          data-testid="donnees-option"
          data-recommande={option.recommande ? 'oui' : undefined}
        >
          {option.recommande ? (
            <div className="md-donnees__recommande">{t('donnees.recommande')}</div>
          ) : null}
          <div className="md-donnees__nom">
            <EnLigne texte={option.nom} />
          </div>
          {option.points.length ? (
            <ul className="md-donnees__points">
              {option.points.map((point, n) => (
                <li key={n}>
                  <EnLigne texte={point} />
                </li>
              ))}
            </ul>
          ) : null}
          {option.verdict ? (
            <div
              className={['md-donnees__verdict', classeDuTon(option.verdict)]
                .filter(Boolean)
                .join(' ')}
            >
              <EnLigne texte={option.verdict.texte} />
            </div>
          ) : null}
        </section>
      ))}
    </div>
  )
}

function Etapes({
  donnees
}: {
  donnees: Extract<Donnees, { forme: 'aw-etapes' }>
}): React.JSX.Element {
  const { t } = useTextesArtefactsEtBandeaux()
  return (
    <ol className="md-donnees__etapes">
      {donnees.etapes.map((etape, rang) => {
        // Une etape sans statut est une etape A FAIRE : c'est la lecture d'un plan.
        const statut = etape.statut ?? 'a-faire'
        return (
          <li key={rang} data-statut={statut}>
            <span
              className="md-donnees__statut"
              role="img"
              aria-label={t(STATUTS[statut].libelle)}
              title={t(STATUTS[statut].libelle)}
            >
              <Glyphe>{STATUTS[statut].glyphe}</Glyphe>
            </span>
            <span className="md-donnees__rang">{rang + 1}.</span>
            <span className="md-donnees__etape">
              <span className="md-donnees__etape-titre">
                <EnLigne texte={etape.titre} />
              </span>
              {etape.detail ? (
                <span className="md-donnees__detail">
                  <EnLigne texte={etape.detail} />
                </span>
              ) : null}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function BlocDonnees({
  donnees,
  source
}: {
  donnees: Donnees
  source: string
}): React.JSX.Element {
  return (
    <div className="md-donnees" data-testid="chat-bloc-donnees" data-forme={donnees.forme}>
      {donnees.titre ? <div className="md-donnees__titre">{donnees.titre}</div> : null}
      {donnees.forme === 'aw-tableau' ? (
        <Tableau donnees={donnees} source={source} />
      ) : donnees.forme === 'aw-comparaison' ? (
        <Comparaison donnees={donnees} />
      ) : (
        <Etapes donnees={donnees} />
      )}
    </div>
  )
}
