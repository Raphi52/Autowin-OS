import { Glyphe } from '../apparence/icones'
import { useTextesChatPanneaux } from '../textes-ecrans/chat-panneaux'
import { Spinner } from './Spinner'
import { useComptesGemini } from './comptes-gemini'
// Mêmes puces que les comptes Claude (.router-account-chip, .router-account-add…) : une seule matière.
import './RouterView.css'

/**
 * LES COMPTES GEMINI (agy), sous l'onglet Gemini du sélecteur de modèle et de la barre de quota.
 *
 * Un bloc à part des comptes Claude parce que la portée diffère : le compte Claude se retient par
 * conversation, alors qu'un seul compte Gemini est actif pour toute l'application (la session d'agy
 * est une entrée unique du coffre Windows, `src/main/providers/agy-comptes.ts`). La lecture et les
 * gestes sont ceux de `useComptesGemini`, les mêmes que la rangée Gemini de Réglages.
 *
 * `idTest` préfixe les `data-testid` : le sélecteur et la barre de quota portent chacun le leur.
 */
export function ComptesGemini({ idTest }: { idTest: string }): React.JSX.Element | null {
  const { t } = useTextesChatPanneaux()
  const { disponible, charge, lecture, occupe, erreur, basculer, ajouter } = useComptesGemini()

  // Un Autowin plus ancien n'expose pas ces canaux : rien à montrer, rien de cassé.
  if (!disponible) return null

  return (
    <div className="router-accounts" data-testid={`${idTest}-accounts`}>
      <span className="router-accounts-title">{t('comptesGemini.titre')}</span>
      <div className="router-accounts-list">
        {/* La première lecture interroge agy (`agy models`, ~2 s mesurées) : sans ce signe, la
            liste vide laissait croire qu'aucun compte n'existait. */}
        {lecture && (
          <span className="router-hint" role="status" data-testid={`${idTest}-accounts-lecture`}>
            <Spinner /> {t('comptesGemini.lecture')}
          </span>
        )}
        {charge?.accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            className={`router-account-chip${account.active ? ' is-active' : ''}`}
            data-testid={`${idTest}-account-${account.id}`}
            aria-pressed={account.active}
            // Le compte actif reste cliquable pendant un ajout : y revenir abandonne la connexion.
            disabled={occupe || (account.active && !charge.addPending)}
            title={account.email ?? account.displayName}
            onClick={() => basculer(account.id)}
          >
            {account.displayName}
            {account.tier && <em className="router-account-tier">{account.tier}</em>}
          </button>
        ))}
        <button
          type="button"
          className="router-account-add"
          data-testid={`${idTest}-account-add`}
          disabled={occupe}
          // Pendant une connexion, le même bouton rouvre sa fenêtre si elle a été fermée.
          title={charge?.addPending ? t('comptesGemini.rouvrir') : undefined}
          onClick={ajouter}
        >
          <Glyphe>
            {charge?.addPending ? t('comptesGemini.connexionEnCours') : t('comptesGemini.ajouter')}
          </Glyphe>
        </button>
      </div>
      {erreur && (
        <p className="router-account-error" role="alert" data-testid={`${idTest}-account-error`}>
          {erreur}
        </p>
      )}
      <p className="router-hint">{t('comptesGemini.aide')}</p>
    </div>
  )
}
