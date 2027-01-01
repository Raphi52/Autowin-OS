import { Glyphe } from '../apparence/icones'
import type { MargeDuCompte } from '../../../shared/model-quotas'
import { formaterDate } from '../langue'
import { useTextesChatPanneaux, texteChatPanneaux as tx } from '../textes-ecrans/chat-panneaux'
import { PourcentPese } from './ChiffrePese'
import { pese } from './chiffre-pese'
import { LIBELLES_FOURNISSEURS } from './provider-labels'
import { quotaGradientColor } from './quota-gradient'
import type { OrchestratorAccounts } from './OrchestratorModelSelector'
import { useComptesChatgpt, type ComptesChatgptPilotes } from './comptes-chatgpt'
import { useComptesGemini, type ComptesGeminiPilotes } from './comptes-gemini'
import { totalDesComptes, type LectureDesMarges } from './marges-des-comptes'
import { Spinner } from './Spinner'
import './RouterView.css'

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

interface Choix extends OrchestratorAccounts {
  idTest: string
  titre: string
  lecture?: string
  ajout?: { ouvrir: () => void; libelle: string; enCours: boolean }
}

function choixApplication(
  service: 'chatgpt' | 'gemini',
  pilote: ComptesChatgptPilotes | ComptesGeminiPilotes
): Choix {
  const { charge, lecture, occupe, erreur, basculer, ajouter } = pilote
  const enCours = charge != null && 'addPending' in charge && charge.addPending === true
  const gemini = service === 'gemini'
  return {
    idTest: `model-quota-${service}`,
    titre: tx(gemini ? 'comptesGemini.titre' : 'comptesChatgpt.titre'),
    lecture: lecture ? tx(gemini ? 'comptesGemini.lecture' : 'comptesChatgpt.lecture') : undefined,
    accounts: charge?.accounts ?? [],
    activeId: charge?.activeId,
    busy: occupe,
    error: erreur,
    onSelect: basculer,
    ajout: {
      ouvrir: ajouter,
      libelle: enCours
        ? tx('comptesGemini.connexionEnCours')
        : tx(gemini ? 'comptesGemini.ajouter' : 'comptesChatgpt.ajouter'),
      enCours
    }
  }
}

/** L'identifiant seul n'est pas unique : chaque service peut avoir un compte « default ». */
function lignesDuGroupe(
  fournisseur: string,
  marges: MargeDuCompte[],
  choix?: Choix
): MargeDuCompte[] {
  const lignes = new Map<string, MargeDuCompte>()
  // Le choix doit rester possible même si la lecture des quotas tarde ou exclut un compte sans session.
  for (const { id, displayName } of choix?.accounts ?? []) {
    lignes.set(id, { fournisseur, compte: id, nom: displayName })
  }
  for (const marge of marges) {
    if (marge.fournisseur === fournisseur) lignes.set(marge.compte, marge)
  }
  return [...lignes.values()]
}

function LigneCompte({
  marge,
  choix,
  avecMarges,
  sertLeFil
}: {
  marge: MargeDuCompte
  choix?: Choix
  avecMarges: boolean
  /** Le modèle du fil est de ce fournisseur. */
  sertLeFil: boolean
}): React.JSX.Element {
  const { t } = useTextesChatPanneaux()
  const { fournisseur, compte, nom = compte, cinqHeures, septJours, vide, relais } = marge
  const identite = choix?.accounts.find(({ id }) => id === compte)
  const actif = compte === (choix?.selectedId ?? choix?.activeId)
  // Un compte est actif dans CHAQUE service : tous cerclés pareil, on ne voyait plus lequel sert ici.
  const enPointilles = actif && !sertLeFil
  const cercle = enPointilles ? ' est-pour-un-autre-modele' : actif ? ' is-active' : ''
  const adresse = identite?.email ?? identite?.displayName ?? nom
  return (
    <li data-testid={`model-quota-marge-${fournisseur}-${compte}`}>
      {choix && identite ? (
        <button
          type="button"
          className={`router-account-chip${cercle}`}
          data-testid={`${choix.idTest}-account-${compte}`}
          title={
            enPointilles
              ? t('quota.marges.autreModele', {
                  compte: adresse,
                  fournisseur: LIBELLES_FOURNISSEURS[fournisseur] ?? fournisseur
                })
              : adresse
          }
          aria-pressed={actif}
          disabled={choix.busy || (actif && !!choix.ajout && !choix.ajout.enCours)}
          onClick={() => choix.onSelect(compte)}
        >
          <span className="marges-des-comptes-nom">{identite.displayName}</span>
          {identite.tier && <em className="router-account-tier">{identite.tier}</em>}
        </button>
      ) : (
        <span className="marges-des-comptes-nom" title={nom}>
          {!choix && <small>{LIBELLES_FOURNISSEURS[fournisseur] ?? fournisseur} </small>}
          {nom}
        </span>
      )}
      {avecMarges &&
        (cinqHeures !== undefined || septJours !== undefined ? (
          <>
            <Fenetre nom="5 h" restant={cinqHeures} />
            <Fenetre nom={t('quota.fenetre.7j')} restant={septJours} />
          </>
        ) : (
          <span className="marges-des-comptes-non-mesure">{t('quota.marges.nonMesure')}</span>
        ))}
      {(vide || relais) && (
        <span className="marges-des-comptes-etat">
          {vide && <b>{etatVide(vide)}</b>}
          {relais && <em>{t('quota.marges.relais')}</em>}
        </span>
      )}
    </li>
  )
}

/**
 * LA MARGE DE CHAQUE COMPTE, tous fournisseurs confondus : c'est là que part la suite quand le compte
 * du fil est vide. Le compte marqué est celui qui a réellement servi au dernier appel du fil, quand ce
 * n'est pas celui du fil. Le cercle plein est le compte retenu pour `fournisseurDuFil` ; les comptes
 * retenus chez les autres fournisseurs sont en pointillés.
 */
export function MargesDesComptes({
  fournisseurDuFil,
  lecture,
  avecMarges,
  claude,
  chatgpt,
  gemini
}: {
  /** Celui du modèle du fil, jamais l'onglet ouvert. */
  fournisseurDuFil: string | undefined
  lecture: LectureDesMarges | undefined
  avecMarges: boolean
  claude?: OrchestratorAccounts
  chatgpt: boolean
  gemini: boolean
}): React.JSX.Element | null {
  const { t } = useTextesChatPanneaux()
  const codex = useComptesChatgpt({ actif: chatgpt })
  const agy = useComptesGemini({ actif: gemini })
  const marges = lecture?.marges ?? []
  const choix = new Map<string, Choix>()
  if (claude?.accounts.length) {
    choix.set('claude', {
      ...claude,
      idTest: 'model-quota',
      titre: `Claude · ${t('quota.compte')}`,
      error: claude.error ? t('quota.actionImpossible', { erreur: claude.error }) : null
    })
  }
  if (chatgpt && codex.disponible) choix.set('codex', choixApplication('chatgpt', codex))
  if (gemini && agy.disponible) choix.set('agy', choixApplication('gemini', agy))
  // Sans choix ni relais, le résumé au-dessus suffit.
  if (!choix.size && (!avecMarges || (lecture?.marges && marges.length < 2))) return null
  const services = new Set([...choix.keys(), ...marges.map((m) => m.fournisseur)])
  return (
    <div className="marges-des-comptes" data-testid={avecMarges ? 'model-quota-marges' : undefined}>
      {avecMarges && <strong>{t('quota.marges.titre')}</strong>}
      {avecMarges && !lecture && <small role="status">{t('quota.marges.lecture')}</small>}
      {lecture && !lecture.marges && <small role="alert">{t('quota.marges.illisibles')}</small>}
      {[...services].map((service, i) => {
        const groupe = choix.get(service)
        const lignes = lignesDuGroupe(service, marges, groupe)
        return (
          <div
            key={service}
            className={i > 0 ? 'debut-de-modele' : undefined}
            data-testid={groupe && `${groupe.idTest}-accounts`}
            role="group"
            aria-label={groupe?.titre ?? LIBELLES_FOURNISSEURS[service] ?? service}
          >
            {groupe && (
              <div className="marges-des-comptes-titre">
                <strong>{groupe.titre}</strong>
                {groupe.ajout && (
                  <button
                    type="button"
                    className="router-account-add"
                    data-testid={`${groupe.idTest}-account-add`}
                    disabled={groupe.busy}
                    title={groupe.ajout.enCours ? t('comptesGemini.rouvrir') : undefined}
                    onClick={groupe.ajout.ouvrir}
                  >
                    <Glyphe>{groupe.ajout.libelle}</Glyphe>
                  </button>
                )}
              </div>
            )}
            {groupe?.lecture && (
              <small role="status">
                <Spinner /> {groupe.lecture}
              </small>
            )}
            <ul>
              {lignes.map((marge) => (
                <LigneCompte
                  key={marge.compte}
                  marge={marge}
                  choix={groupe}
                  avecMarges={!!lecture?.marges}
                  sertLeFil={service === fournisseurDuFil}
                />
              ))}
            </ul>
            {groupe?.error && (
              <p
                className="router-account-error"
                role="alert"
                data-testid={`${groupe.idTest}-account-error`}
              >
                {groupe.error}
              </p>
            )}
          </div>
        )
      })}
      {avecMarges && <small>{t('quota.marges.aide')}</small>}
    </div>
  )
}

/** Ce qui reste sur tous les comptes ensemble : la dernière ligne de la popup, hors de ce qui défile. */
export function TotalDesComptes({
  lecture
}: {
  lecture: LectureDesMarges | undefined
}): React.JSX.Element | null {
  const { t } = useTextesChatPanneaux()
  const total = totalDesComptes(lecture?.marges ?? [])
  if (!total) return null
  const { comptes, vides, cinqHeures, septJours } = total
  return (
    <div
      className="marges-des-comptes est-le-total"
      data-testid="model-quota-total"
      title={t('quota.total.aide')}
    >
      <ul>
        <li>
          <strong className="marges-des-comptes-nom">{t('quota.total.titre')}</strong>
          <small className="marges-des-comptes-etat">
            {t('quota.total.comptes', { n: comptes })}
            {vides > 0 &&
              ` · ${t(vides > 1 ? 'quota.total.vides' : 'quota.total.vide', { n: vides })}`}
          </small>
          <Fenetre nom="5 h" restant={cinqHeures} />
          <Fenetre nom={t('quota.fenetre.7j')} restant={septJours} />
        </li>
      </ul>
    </div>
  )
}
