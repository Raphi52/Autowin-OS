import { useEffect, useState } from 'react'
import type { MargeDuCompte, ModelQuotaSnapshot } from '../../../shared/model-quotas'
import { formaterDate } from '../langue'
import { useTextesChatPanneaux, texteChatPanneaux as tx } from '../textes-ecrans/chat-panneaux'
import { PourcentPese } from './ChiffrePese'
import { pese } from './chiffre-pese'
import { LIBELLES_FOURNISSEURS } from './provider-labels'
import { quotaGradientColor } from './quota-gradient'

/** « 14:30 » aujourd'hui, « 19/12 14:30 » un autre jour : une heure seule ferait croire à ce soir. */
function heureDeRetour(iso: string): string {
  const date = new Date(iso)
  const memeJour = date.toDateString() === new Date().toDateString()
  return formaterDate(date, {
    ...(memeJour ? {} : { day: '2-digit', month: '2-digit' }),
    hour: '2-digit',
    minute: '2-digit'
  })
}

function etatVide({ presque, jusqua }: NonNullable<MargeDuCompte['vide']>): string {
  if (!jusqua) return tx(presque ? 'quota.marges.presqueVide' : 'quota.marges.vide')
  return tx(presque ? 'quota.marges.presqueVideJusqua' : 'quota.marges.videJusqua', {
    heure: heureDeRetour(jusqua)
  })
}

const pourcent = (restant: number | undefined): string =>
  restant === undefined ? '—' : `${Math.round(restant)} %`

/** « 5 h 73 % » sur sa jauge. Restant inconnu : pas de jauge, une piste nue se lirait « vide ». */
function Fenetre({ nom, restant }: { nom: string; restant?: number }): React.JSX.Element {
  return (
    <span className="marges-des-comptes-fenetre" style={pese(restant ?? 0)}>
      <small>{nom}</small> <PourcentPese texte={pourcent(restant)} valeur={restant ?? 0} />
      {restant !== undefined && (
        <span className="marges-des-comptes-jauge" aria-hidden="true">
          <i style={{ width: `${restant}%`, background: quotaGradientColor(restant) }} />
        </span>
      )}
    </span>
  )
}

/**
 * LA MARGE DE CHAQUE COMPTE, tous fournisseurs confondus : c'est là que part la suite quand le compte
 * du fil est vide. Le compte marqué est celui qui a réellement servi au dernier appel du fil, quand ce
 * n'est pas celui du fil.
 *
 * `releve` : les quotas affichés au-dessus. La liste se relit avec eux, donc aussi au bouton Actualiser
 * et après un changement de compte ; le processus principal garde ses mesures une minute.
 */
export function MargesDesComptes({
  fil,
  releve
}: {
  fil: string | null
  releve: ModelQuotaSnapshot | undefined
}): React.JSX.Element | null {
  const { t } = useTextesChatPanneaux()
  const [lu, setLu] = useState<{ fil: string | null; marges?: MargeDuCompte[] }>()

  useEffect(() => {
    if (typeof window.api?.margesDesComptes !== 'function') return
    let actif = true
    void window.api.margesDesComptes(fil ?? undefined).then(
      (marges) => actif && setLu({ fil, marges }),
      () => actif && setLu({ fil })
    )
    return () => {
      actif = false
    }
  }, [fil, releve])

  // Un Autowin plus ancien n'expose pas ce canal : rien à montrer, rien de cassé.
  if (typeof window.api?.margesDesComptes !== 'function') return null
  // Le relais marqué est celui d'UN fil : la liste d'un autre fil ne s'affiche jamais sous celui-ci.
  const courant = lu?.fil === fil ? lu : undefined
  // Un compte seul n'a pas de relais : ses quotas sont déjà au-dessus.
  if (courant?.marges && courant.marges.length < 2) return null

  return (
    <div className="marges-des-comptes" data-testid="model-quota-marges">
      <strong>{t('quota.marges.titre')}</strong>
      {!courant && <small role="status">{t('quota.marges.lecture')}</small>}
      {courant && !courant.marges && <small role="alert">{t('quota.marges.illisibles')}</small>}
      {courant?.marges && (
        <ul>
          {courant.marges.map((marge, i, marges) => {
            const { fournisseur, compte, nom = compte, cinqHeures, septJours, vide, relais } = marge
            const mesure = cinqHeures !== undefined || septJours !== undefined
            const autreModele = i > 0 && marges[i - 1].fournisseur !== fournisseur
            return (
              <li
                key={`${fournisseur}/${compte}`}
                className={autreModele ? 'debut-de-modele' : undefined}
                data-testid={`model-quota-marge-${fournisseur}-${compte}`}
              >
                <span className="marges-des-comptes-nom" title={nom}>
                  <small>{LIBELLES_FOURNISSEURS[fournisseur] ?? fournisseur}</small> {nom}
                </span>
                {mesure ? (
                  <>
                    <Fenetre nom="5 h" restant={cinqHeures} />
                    <Fenetre nom={t('quota.fenetre.7j')} restant={septJours} />
                  </>
                ) : (
                  <span className="marges-des-comptes-non-mesure">
                    {t('quota.marges.nonMesure')}
                  </span>
                )}
                {(vide || relais) && (
                  <span className="marges-des-comptes-etat">
                    {vide && <b>{etatVide(vide)}</b>}
                    {relais && <em>{t('quota.marges.relais')}</em>}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <small>{t('quota.marges.aide')}</small>
    </div>
  )
}
