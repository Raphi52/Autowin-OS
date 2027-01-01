import { Glyphe } from '../apparence/icones'
import { useTextesChatPanneaux } from '../textes-ecrans/chat-panneaux'
import { Spinner } from './Spinner'
import { useComptesChatgpt } from './comptes-chatgpt'
// Mêmes puces que les comptes Claude et Gemini (.router-account-chip, .router-account-add…) : une seule matière.
import './RouterView.css'

/**
 * LES COMPTES CHATGPT (Codex), sous l'onglet ChatGPT du sélecteur de modèle et de la barre de quota.
 *
 * Un bloc à part des comptes Claude parce que la portée diffère : le compte Claude se retient par
 * conversation, alors qu'un seul compte ChatGPT est actif pour toute l'application (chaque compte
 * garde sa propre session dans son `CODEX_HOME`, `src/main/providers/codex-comptes.ts`).
 *
 * `idTest` préfixe les `data-testid` : le sélecteur et la barre de quota portent chacun le leur.
 */
export function ComptesChatgpt({ idTest }: { idTest: string }): React.JSX.Element | null {
  const { t } = useTextesChatPanneaux()
  const { disponible, charge, lecture, occupe, erreur, basculer, ajouter } = useComptesChatgpt()

  // Un Autowin plus ancien n'expose pas ces canaux : rien à montrer, rien de cassé.
  if (!disponible) return null

  return (
    <div className="router-accounts" data-testid={`${idTest}-accounts`}>
      <span className="router-accounts-title">{t('comptesChatgpt.titre')}</span>
      <div className="router-accounts-list">
        {/* La première lecture interroge Codex (`account/read`, 2 à 4 s par compte) : sans ce signe,
            la liste vide laissait croire qu'aucun compte n'existait. */}
        {lecture && (
          <span className="router-hint" role="status" data-testid={`${idTest}-accounts-lecture`}>
            <Spinner /> {t('comptesChatgpt.lecture')}
          </span>
        )}
        {charge?.accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            className={`router-account-chip${account.active ? ' is-active' : ''}`}
            data-testid={`${idTest}-account-${account.id}`}
            aria-pressed={account.active}
            disabled={occupe || account.active}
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
          onClick={ajouter}
        >
          <Glyphe>{t('comptesChatgpt.ajouter')}</Glyphe>
        </button>
      </div>
      {erreur && (
        <p className="router-account-error" role="alert" data-testid={`${idTest}-account-error`}>
          {erreur}
        </p>
      )}
      <p className="router-hint">{t('comptesChatgpt.aide')}</p>
    </div>
  )
}
