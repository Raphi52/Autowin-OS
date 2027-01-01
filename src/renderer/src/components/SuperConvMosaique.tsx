import { memo, useEffect, useState } from 'react'
import { Glyphe, IconeGeste } from '../apparence/icones'
import { relectureEnEchec, type LotDuPlan, type PlanDeLots } from '../../../shared/plan-de-lots'
import { useTextesChatFilsEtLots } from '../textes-ecrans/chat-fils-et-lots'
import { formatDuration, summarizeConversationCost } from './conversation-cost'
import { enchainementDuLot, rangsLisibles } from './enchainement-des-lots'
import { calculerFrise, lotsNonLus, planEnMouvement } from './frise-des-lots'
import {
  CLE_ETAT,
  INCONNU,
  coutDuFil,
  coutTotalDesLots,
  dureeDuLot,
  heure,
  lireReduits,
  ouvrirFil,
  planArretable,
  planReprenable,
  relanceAuClic,
  retenirReduits,
  useAnciensPlansDuChef,
  useCoutsDesLots,
  usePhrasesDesLots,
  type CoutsParFil
} from './lots-mesures'
import { Spinner } from './Spinner'
import './SuperConvMosaique.css'

/*
 * LA SUPER CONV DANS LA MOSAÏQUE (2026-10-30 — /draft, « implémente 5 et 6 »).
 *
 * Avant : un plan de lots ouvrait une fenêtre par fil (le chef, puis chaque lot), et la mosaïque
 * se remplissait de cases sans lien visible entre elles. Choix de l'utilisateur, deux maquettes
 * mélangées :
 *  - la 6 (« Frise qui suit ») : UNE case pour toute la super conv, des onglets Chef · 1 · 2 …
 *    avec la pastille d'état de chaque lot ; la frise est pleine dans l'onglet Chef et se réduit à
 *    la piste du lot dans son onglet ;
 *  - la 5 (« Frise pleine ») : dans l'onglet Chef, les chiffres du plan en tête (faits, tours, coût,
 *    écoulé) et une piste haute par lot — barre sur l'axe des heures, coût, état, durée, ce que dit
 *    le fil, et « Relancer » sur un lot en échec.
 * Les mesures (coût d'un fil, durée, droit de relancer, plan relu) sont celles du tableau des lots,
 * partagées par `lots-mesures.ts` : une seconde façon de les calculer serait une seconde vérité.
 *
 * LES COULOIRS (2026-10-31 — /draft, « Implémenter la 1 · Couloirs ») remplacent les
 * pistes de la frise pleine. Une piste par lot donnait sept lignes presque vides et une barre sans
 * rien dessus : c'était laid, et l'œil devait relier chaque barre à son nom, à gauche. Le lot est
 * maintenant un bloc posé sur l'axe, titre et état dedans ; ceux qui n'ont pas démarré passent dans
 * la file, dessous. La vue d'un lot garde sa piste réduite, avec le même remplissage que les blocs.
 * (« faut un lot par ligne »), chaque lot lancé a sa ligne.
 *
 * PLUS D'AXE DES HEURES (2026-10-31 : « pour ce bloc la disposition est pourrie, enlève le
 * côté timeline, prends toute la longueur, mais écris la durée et quelle étape se lance après laquelle
 * et tout ce qu'on avait »). Posé sur l'axe d'un plan de 13 h, un lot de 40 min devenait un bloc de
 * 70 px au titre coupé. Chaque lot, lancé ou non, a maintenant toute la largeur, en colonnes alignées
 * d'une ligne à l'autre (`LigneDeLot`) : ce que l'axe disait par la position s'écrit — heures, durée,
 * et le lot après lequel il part (`enchainement-des-lots.ts`).
 * La vue d'un lot a perdu sa voie à son tour (même jour : « remplace aussi la petite barre
 * de temps par la même ligne que dans la liste du chef ») : « ← Retour », puis la ligne du lot telle
 * que le chef la montre, titre compris mais sans lien, puisque le lot est déjà ouvert.
 *
 * PLUS D'ONGLETS (2026-10-31 : « je veux pas d'onglets, je veux que cliquer sur une ligne
 * m'emmène vers la conv en question, et qu'après il y ait un bouton retour »). La frise est le seul
 * chemin vers les lots : une ligne ouvre un lot, « ← Retour » ramène au chef. Ce que disaient les
 * onglets (question, spinner, fini pas lu) est passé sur ces lignes. `OngletSuperConv` garde son nom :
 * il dit quelle vue est ouverte, le chef ou un lot.
 */

export type OngletSuperConv = 'chef' | number

/**
 * Cadence du bandeau tant qu'un lot tourne : la barre avance, et la phrase des lots est relue. Elle
 * n'est PAS relue à chaque mot écrit : chaque relecture redessine la case, saisie comprise, et c'est
 * ce redessin à chaque image qui gelait la mosaïque.
 */
const RELEVE_MS = 10_000

/**
 * L'heure qui fait avancer la barre d'un lot en cours : relue toutes les RELEVE_MS, et SEULEMENT
 * tant qu'un lot tourne (une frise immobile ne réveille personne). Le premier relevé part tout de
 * suite : sans lui, un plan qui redémarre après une longue pause dessinerait « maintenant » dans le
 * passé.
 */
function useMaintenant(enMouvement: boolean): number {
  const [maintenant, setMaintenant] = useState(() => Date.now())
  useEffect(() => {
    if (!enMouvement) return
    const relever = (): void => setMaintenant(Date.now())
    const premier = window.setTimeout(relever, 0)
    const id = window.setInterval(relever, RELEVE_MS)
    return () => {
      window.clearTimeout(premier)
      window.clearInterval(id)
    }
  }, [enMouvement])
  return maintenant
}

/**
 * Le repère d'une ligne de lot, devant son titre. Un lot qui travaille porte LE spinner de l'app,
 * comme sa ligne dans la liste des fils. Une question attendue passe devant : c'est ce qui
 * réclame l'utilisateur. Un autre état se lit déjà sur la ligne : rien à ajouter.
 */
function RepereDeLot({
  lot,
  question
}: {
  lot: LotDuPlan
  question: boolean
}): React.JSX.Element | null {
  if (!question && lot.etat !== 'en-cours') return null
  return (
    <span className="scm-repere">
      {question ? (
        <span className="conversation-state is-asking" aria-hidden="true" />
      ) : (
        <Spinner size={13} />
      )}
    </span>
  )
}

/** Ce que dit la colonne « enchaînement » d'un lot, et son infobulle. */
function texteDEnchainement(
  plan: PlanDeLots,
  lot: LotDuPlan,
  t: ReturnType<typeof useTextesChatFilsEtLots>['t']
): { texte: string; titre: string } {
  const e = enchainementDuLot(plan, lot)
  if (e.genre === 'apres')
    return {
      texte: t('superConv.apres', { rangs: rangsLisibles(e.rangs) }),
      titre: t('superConv.apres.titre', { rangs: e.rangs.join(', ') })
    }
  if (e.genre === 'relais')
    return {
      texte: t('superConv.relais', { rang: e.rang }),
      titre: t('superConv.relais.titre', { rang: e.rang })
    }
  if (e.genre === 'fichiers')
    return {
      texte: t('superConv.attendFichiers', { rang: e.rang }),
      titre: t('superConv.attendFichiers.titre', {
        rang: e.rang,
        fichiers: e.fichiers.map(cheminCourt).join(', ')
      })
    }
  if (e.genre === 'libre') return { texte: t('superConv.libre'), titre: t('superConv.libre.titre') }
  return { texte: t('superConv.enFile'), titre: t('superConv.enFile.titre', { n: plan.parallele }) }
}

/** « D:\Projet\Serveur\Recopie » → « Serveur\Recopie » : la fin du chemin suffit à le reconnaître. */
function cheminCourt(chemin: string): string {
  const morceaux = chemin.split(/[\\/]+/u).filter(Boolean)
  return morceaux.slice(-2).join(chemin.includes('\\') ? '\\' : '/')
}

/**
 * Un lot, lancé ou non, sur toute la largeur. Ses colonnes s'alignent sur celles des
 * autres lignes (sous-grille, SuperConvMosaique.css) : titre, état, enchaînement, heures, durée,
 * coût, ce que dit le fil, et « Relancer » s'il y a lieu. Le titre est un bouton étiré sur toute la
 * ligne : c'est la ligne entière qu'on clique, et son infobulle redonne ce que la largeur a coupé.
 * Un lot qui tourne compte sa durée sur l'horloge du bandeau (`useMaintenant`), relevée toutes les
 * RELEVE_MS : la durée n'est donc jamais figée.
 * Sans `onOuvrir` (la vue du lot lui-même), le titre n'est plus un bouton : il n'y a rien à ouvrir.
 * Sans `onRelancer` (le plan d'un collègue), aucun bouton « Relancer » : rien d'ici ne pilote son plan.
 */
function LigneDeLot({
  plan,
  lot,
  maintenant,
  couts,
  phrase,
  question,
  nonLu,
  occupe,
  onOuvrir,
  onRelancer,
  sansEnchainement = false
}: {
  plan: PlanDeLots
  lot: LotDuPlan
  maintenant: number
  couts: CoutsParFil
  phrase?: string
  question: boolean
  nonLu: boolean
  occupe: boolean
  onOuvrir?: (rang: number) => void
  onRelancer?: (rang: number) => void
  /** Le plan d'un collègue : ses dépendances et ses départs ne sont pas partagés, rien ne s'invente. */
  sansEnchainement?: boolean
}): React.JSX.Element {
  const { langue, t } = useTextesChatFilsEtLots()
  const cout = coutDuFil(couts, lot.fil)
  const libelleCout = cout ? summarizeConversationCost(cout).label : ''
  const mot = t(CLE_ETAT[lot.etat])
  const enchainement = sansEnchainement
    ? { texte: '', titre: '' }
    : texteDEnchainement(plan, lot, t)
  // Un lot qui attend un autre lot pour un fichier commun le DIT en clair sur sa ligne : sinon
  // « attend le 10 » laisse deviner pourquoi deux lots prêts ne tournent pas ensemble.
  const attendFichiers = lot.etat === 'a-faire' && enchainementDuLot(plan, lot).genre === 'fichiers'
  const dit = lot.raison ?? phrase ?? (attendFichiers ? enchainement.titre : '')
  const enCours = lot.etat === 'en-cours'
  const heures = lot.debut
    ? `${heure(lot.debut)} → ${lot.fin ? heure(lot.fin) : enCours ? '…' : INCONNU}`
    : ''
  const fin = lot.fin ?? (enCours ? maintenant : undefined)
  const duree = lot.debut && fin ? (formatDuration(fin - lot.debut) ?? INCONNU) : INCONNU
  // Un lot dont le titre n'est pas connu (le rang d'un collègue sans fil) garde un repère lisible.
  const titreDuLot = `${lot.rang} · ${lot.titre || INCONNU}`
  const infobulle = [
    titreDuLot,
    [mot, enchainement.texte, heures, lot.debut ? duree : '', libelleCout]
      .filter(Boolean)
      .join(' · '),
    question ? t('superConv.ligne.question') : nonLu ? t('superConv.ligne.nonLu') : '',
    dit,
    onOuvrir && lot.fil ? t('superConv.piste.titre', { rang: lot.rang }) : ''
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <div
      role="listitem"
      className={`scm-piste scm-bloc scm-etat--${lot.etat}${nonLu ? ' is-non-lu' : ''}`}
      data-testid={`scm-piste-${lot.rang}`}
    >
      {onOuvrir ? (
        <button
          type="button"
          className="scm-nom"
          disabled={!lot.fil}
          title={infobulle}
          onClick={() => onOuvrir(lot.rang)}
        >
          <RepereDeLot lot={lot} question={question} />
          {titreDuLot}
        </button>
      ) : (
        <span className="scm-nom" title={infobulle}>
          <RepereDeLot lot={lot} question={question} />
          {titreDuLot}
        </span>
      )}
      <span className="scm-pastille">{mot}</span>
      <span
        className="scm-enchainement"
        data-testid={`scm-piste-${lot.rang}-enchainement`}
        title={enchainement.titre}
      >
        {enchainement.texte}
      </span>
      <span className="scm-heures">{heures}</span>
      <span
        className="scm-duree"
        data-testid={`scm-piste-${lot.rang}-duree`}
        title={dureeDuLot(lot, langue).titre}
      >
        {lot.debut ? duree : ''}
      </span>
      <span className="scm-cout" data-testid={`scm-piste-${lot.rang}-cout`}>
        {libelleCout}
      </span>
      <span className="scm-phrase">{dit}</span>
      <span className="scm-ligne-geste">
        {onRelancer && (
          <BoutonRelance plan={plan} lot={lot} occupe={occupe} onRelancer={onRelancer} />
        )}
      </span>
    </div>
  )
}

/**
 * « Relancer le 5 », au bout de la ligne de son lot (avant, dans la file, qu'un bloc
 * étroit ne pouvait pas porter). Un bouton par lot relançable, un échec comme un lot interrompu ou qui
 * attend le chef (`relanceAuClic`).
 */
function BoutonRelance({
  plan,
  lot,
  occupe,
  onRelancer
}: {
  plan: PlanDeLots
  lot: LotDuPlan
  occupe: boolean
  onRelancer: (rang: number) => void
}): React.JSX.Element | null {
  const { langue, t } = useTextesChatFilsEtLots()
  const relance = relanceAuClic(plan, lot, langue)
  if (!relance) return null
  return (
    <button
      type="button"
      className="scm-relancer"
      data-testid={`scm-piste-${lot.rang}-relancer`}
      disabled={occupe || !relance.possible}
      title={
        relance.possible
          ? t('lots.relance.titre', {
              rang: lot.rang,
              fil: lot.fil ?? t('lots.relance.nouveauFil')
            })
          : relance.raison
      }
      onClick={() => onRelancer(lot.rang)}
    >
      {t('superConv.relancerLot', { rang: lot.rang })}
    </button>
  )
}

/**
 * LES PLANS PRÉCÉDENTS DU CHEF (2026-10-31 : « masque aussi les lots des anciens plans d'un
 * même chef dans la liste de gauche, et rends-les accessibles depuis le bloc de la conv chef »). Leurs
 * lots n'ont plus de ligne dans la liste : ce bloc est leur seul chemin. Une ligne par ancien plan, le
 * plus récent d'abord, un bouton par lot qui a un fil. Mêmes classes que la file : un ancien lot se lit
 * comme un lot en attente, avec son état et l'animation d'une question.
 */
function PlansPrecedents({
  chef,
  questions
}: {
  chef: string
  questions?: ReadonlySet<string>
}): React.JSX.Element | null {
  const { t } = useTextesChatFilsEtLots()
  const anciens = useAnciensPlansDuChef(chef)
  if (anciens.length === 0) return null
  return (
    <>
      {anciens.map((ancien) => (
        <div key={ancien.id} className="scm-file" data-testid={`scm-ancien-${ancien.id}`}>
          <span className="scm-file-titre">{t('superConv.anciens', { titre: ancien.titre })}</span>
          {ancien.lots.map((lot) => {
            const fil = lot.fil
            if (!fil) return null
            return (
              <span
                key={lot.rang}
                className={`scm-piste scm-file-lot scm-etat--${lot.etat}`}
                data-testid={`scm-ancien-${ancien.id}-${lot.rang}`}
              >
                <button
                  type="button"
                  className="scm-nom"
                  title={t('superConv.anciens.ouvrir', { rang: lot.rang, titre: ancien.titre })}
                  onClick={() => ouvrirFil(fil)}
                >
                  <RepereDeLot lot={lot} question={Boolean(questions?.has(fil))} />
                  {lot.rang} · {lot.titre}
                </button>
                <span className="scm-pastille">{t(CLE_ETAT[lot.etat])}</span>
              </span>
            )
          })}
        </div>
      ))}
    </>
  )
}

/**
 * LE BANDEAU DE LA CASE, au-dessus du fil : sur le chef, la frise pleine, une ligne cliquable par lot ;
 * sur un lot, sa piste et « ← Retour ». Il porte l'horloge, les coûts et le geste « Relancer ».
 */
export function BandeauSuperConv({
  plan,
  onglet,
  gestesDuPlan = false,
  chezUnCollegue = false,
  questions,
  nonLus,
  onOuvrirLot,
  onRetour
}: {
  plan: PlanDeLots
  onglet: OngletSuperConv
  /**
   * Arrêter et Reprendre dans la ligne des chiffres : la case de mosaïque n'a aucun autre
   * moyen de piloter le plan. La vue chat les laisse au tableau du bas du fil : deux boutons pour le
   * même geste à l'écran, c'est lequel croire.
   */
  gestesDuPlan?: boolean
  /**
   * Le plan d'un collègue, lu sur le partage (`lots-chez-le-collegue.ts`). Ce poste ne tient ni ses
   * coûts, ni ce que disent ses lots, ni ses anciens plans : ses identifiants de fils y désignent
   * MES fils, les lire montrerait mes chiffres sous ses lots. Ses tours ne sont pas partagés. Et
   * rien d'ici ne pilote son plan : ni Relancer, ni Arrêter, ni Reprendre.
   */
  chezUnCollegue?: boolean
  /** Les fils de lot qui attendent ta réponse. STABLE d'un rendu à l'autre. */
  questions?: ReadonlySet<string>
  /** Les lots finis depuis ton dernier passage, par rang. */
  nonLus?: ReadonlySet<number>
  onOuvrirLot: (rang: number) => void
  /** « ← Retour », sur un lot : revient au chef. */
  onRetour: () => void
}): React.JSX.Element {
  const { langue, t } = useTextesChatFilsEtLots()
  const maintenant = useMaintenant(planEnMouvement(plan))
  const attendTaReponse = (lot: LotDuPlan): boolean => Boolean(lot.fil && questions?.has(lot.fil))
  // Sans plan, ces lectures ne partent pas : voir `chezUnCollegue`.
  const couts = useCoutsDesLots(chezUnCollegue ? null : plan)
  const phrases = usePhrasesDesLots(chezUnCollegue ? null : plan, maintenant)
  const frise = calculerFrise(plan, maintenant)
  // Même mémoire que le tableau des lots : réduire l'un réduit l'autre, retenu sur le poste.
  const [reduits, setReduits] = useState<string[]>(lireReduits)
  const [geste, setGeste] = useState<{ enCours: boolean; erreur?: string }>({ enCours: false })
  const reduit = reduits.includes(plan.id)
  const basculer = (): void => {
    const suivants = reduit
      ? reduits.filter((id) => id !== plan.id)
      : [...reduits.filter((id) => id !== plan.id), plan.id]
    setReduits(suivants)
    retenirReduits(suivants)
  }
  // Toute la ligne des chiffres bascule, pas seulement sa flèche. Ses boutons gardent leur propre
  // geste (sans quoi la flèche compterait double), et surligner un chiffre pour le copier ne replie rien.
  const basculerParLaLigne = (e: React.MouseEvent<HTMLElement>): void => {
    if ((e.target as Element).closest('button')) return
    if (window.getSelection()?.isCollapsed === false) return
    basculer()
  }
  // Le plan changé revient par le signal du coordinateur (`usePlanDuChef`) : rien à poser ici.
  const agir = (
    action: 'relancer' | 'arreter' | 'reprendre' | 'refaire-relecture' | 'terminer-sans-relecture',
    rang?: number
  ): void => {
    if (geste.enCours || typeof window.api?.plansDeLots !== 'function') return
    setGeste({ enCours: true })
    window.api.plansDeLots(action, plan.chef, plan.id, rang).then(
      (r) => setGeste({ enCours: false, ...(r.ok ? {} : { erreur: r.erreur }) }),
      (e: unknown) =>
        setGeste({ enCours: false, erreur: e instanceof Error ? e.message : String(e) })
    )
  }
  const relancer = chezUnCollegue ? undefined : (rang: number): void => agir('relancer', rang)
  const gestes = gestesDuPlan && !chezUnCollegue

  if (onglet !== 'chef') {
    const lot = plan.lots.find((l) => l.rang === onglet)
    if (!lot) return <></>
    return (
      <section
        className="scm-bandeau scm-bandeau--lot"
        aria-label={t('superConv.frise.aria')}
        data-testid="scm-piste-reduite"
      >
        <div className="scm-lot-tete">
          <button
            type="button"
            className="scm-retour"
            data-testid="scm-retour"
            title={t('superConv.retour.titre', { titre: plan.titre })}
            onClick={onRetour}
          >
            <span aria-hidden="true">
              <Glyphe>←</Glyphe>
            </span>{' '}
            {t('superConv.retour')}
          </button>
          <div className="scm-pistes">
            <div
              role="list"
              className={`scm-lignes${relancer && relanceAuClic(plan, lot, langue) ? ' scm-lignes--relance' : ''}`}
            >
              <LigneDeLot
                plan={plan}
                lot={lot}
                maintenant={maintenant}
                couts={couts}
                phrase={phrases[lot.rang]}
                question={attendTaReponse(lot)}
                nonLu={false}
                occupe={geste.enCours}
                onRelancer={relancer}
                sansEnchainement={chezUnCollegue}
              />
            </div>
          </div>
        </div>
        {geste.erreur ? (
          <div className="scm-erreur" role="alert">
            {geste.erreur}
          </div>
        ) : null}
      </section>
    )
  }

  const faits = plan.lots.filter((l) => l.etat === 'fait').length
  const relancables = Boolean(relancer) && plan.lots.some((l) => relanceAuClic(plan, l, langue))
  return (
    <section
      className={`scm-bandeau scm-bandeau--chef${reduit ? ' is-reduit' : ''}`}
      aria-label={t('superConv.frise.aria')}
      data-testid="scm-frise"
      data-reduit={reduit ? 'oui' : undefined}
    >
      <div className="scm-chiffres" onClick={basculerParLaLigne}>
        <span className="scm-kicker">{t('lots.kicker')}</span>
        <span className="scm-chiffre" data-testid="scm-chiffre-faits">
          <b>
            {faits}/{plan.lots.length}
          </b>{' '}
          {t('superConv.chiffre.faits')}
        </span>
        <span className="scm-chiffre">
          <b>{chezUnCollegue ? INCONNU : plan.toursLances}</b> {t('superConv.chiffre.tours')}
        </span>
        <span className="scm-chiffre" title={t('lots.cout.titre')}>
          <b>{coutTotalDesLots(plan, couts, langue)}</b> {t('superConv.chiffre.cout')}
        </span>
        <span className="scm-chiffre">
          <b>{frise ? (formatDuration(frise.ecoule) ?? INCONNU) : INCONNU}</b>{' '}
          {t('superConv.chiffre.ecoule')}
        </span>
        <span className="scm-actions">
          {gestes && relectureEnEchec(plan) ? (
            <>
              <button
                type="button"
                className="scm-geste scm-geste--principal"
                disabled={geste.enCours}
                title={t('lots.relecture.refaire.titre')}
                onClick={() => agir('refaire-relecture')}
              >
                {t('lots.relecture.refaire')}
              </button>
              <button
                type="button"
                className="scm-geste"
                disabled={geste.enCours}
                title={t('lots.relecture.terminer.titre')}
                onClick={() => agir('terminer-sans-relecture')}
              >
                {t('lots.relecture.terminer')}
              </button>
            </>
          ) : null}
          {gestes && planReprenable(plan) ? (
            <button
              type="button"
              className="scm-geste scm-geste--principal"
              data-testid="scm-reprendre"
              disabled={geste.enCours}
              onClick={() => agir('reprendre')}
            >
              {t('lots.reprendre')}
            </button>
          ) : null}
          {gestes && planArretable(plan) ? (
            <button
              type="button"
              className="scm-geste"
              data-testid="scm-arreter"
              disabled={geste.enCours}
              onClick={() => agir('arreter')}
            >
              {t('lots.arreter')}
            </button>
          ) : null}
          <button
            type="button"
            className="scm-reduire"
            data-testid="scm-reduire"
            aria-expanded={!reduit}
            aria-label={reduit ? t('lots.agrandir') : t('lots.reduire')}
            title={reduit ? t('lots.agrandir.titre') : t('lots.reduire.titre')}
            onClick={basculer}
          >
            {/* Une flèche plutôt que le mot (2026-11-26) : bas = déplié, haut = réduit, comme les
                chevrons du fil (CadrageHypotheses.css). Le mot reste dans aria-label et l'infobulle. */}
            <span className="scm-reduire-fleche" aria-hidden="true">
              <IconeGeste nom="deplier" taille={12} />
            </span>
          </button>
        </span>
      </div>
      {reduit ? null : (
        <div className="scm-pistes">
          <div
            role="list"
            className={`scm-lignes${relancables ? ' scm-lignes--relance' : ''}`}
            data-testid="scm-lignes"
          >
            {[...plan.lots]
              .sort((a, b) => a.rang - b.rang)
              .map((lot) => (
                <LigneDeLot
                  key={lot.rang}
                  plan={plan}
                  lot={lot}
                  maintenant={maintenant}
                  couts={couts}
                  phrase={phrases[lot.rang]}
                  question={attendTaReponse(lot)}
                  nonLu={Boolean(nonLus?.has(lot.rang))}
                  occupe={geste.enCours}
                  onOuvrir={onOuvrirLot}
                  onRelancer={relancer}
                  sansEnchainement={chezUnCollegue}
                />
              ))}
          </div>
          {!chezUnCollegue && <PlansPrecedents chef={plan.chef} questions={questions} />}
        </div>
      )}
      {geste.erreur ? (
        <div className="scm-erreur" role="alert">
          {geste.erreur}
        </div>
      ) : null}
    </section>
  )
}

/**
 * LA MÊME SUPER CONV DANS LE PANNEAU DE CHAT (2026-10-30 : « quand je suis sur une conv
 * chef ça doit l'afficher comme la vue mosaïque dans la vue chat »). Même frise que la case de
 * mosaïque, sous l'en-tête du chat ; le fil et la saisie restent ceux du panneau.
 * Monter une vraie fenêtre de mosaïque à sa place aurait retiré au chef ce qui n'existe que dans le
 * panneau : l'autorisation de production, Ctrl+F, Reprendre, le dépôt de fichiers, « Arrêter ».
 *
 * La vue ouverte est le fil actif du chat : ouvrir un lot, c'est ouvrir son fil. `memo` : ChatView
 * se redessine à chaque mot d'un flux, et rien ici ne dépend du texte en cours (voir RELEVE_MS). Les
 * `questions` restent donc le même Set tant qu'aucune ne change : un Set neuf à chaque rendu
 * annulerait le `memo`.
 */
export const SuperConvDuChat = memo(function SuperConvDuChat({
  plan,
  onglet,
  questions
}: {
  plan: PlanDeLots
  onglet: OngletSuperConv
  /** Voir `BandeauSuperConv` : les fils de lot qui attendent ta réponse. */
  questions?: ReadonlySet<string>
}): React.JSX.Element {
  // Un lot fini APRÈS l'arrivée sur la super conv et pas encore regardé garde sa ligne dorée.
  const [ouvertLe] = useState(() => Date.now())
  const [vusLe, setVusLe] = useState<Readonly<Record<number, number>>>({})
  const choisir = (suivant: OngletSuperConv): void => {
    const maintenant = Date.now()
    setVusLe((vus) => ({
      ...vus,
      ...(typeof onglet === 'number' ? { [onglet]: maintenant } : {}),
      ...(typeof suivant === 'number' ? { [suivant]: maintenant } : {})
    }))
    const fil = suivant === 'chef' ? plan.chef : plan.lots.find((l) => l.rang === suivant)?.fil
    if (fil) ouvrirFil(fil)
  }
  return (
    <div className="scm-chat" data-testid="scm-chat">
      <BandeauSuperConv
        plan={plan}
        onglet={onglet}
        questions={questions}
        nonLus={lotsNonLus(plan, vusLe, ouvertLe, onglet)}
        onOuvrirLot={choisir}
        onRetour={() => choisir('chef')}
      />
    </div>
  )
})
