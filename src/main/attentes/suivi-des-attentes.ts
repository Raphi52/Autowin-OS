import { attenteDeLaCommande } from '../../../scripts/places-de-tests.mjs'
import { ligneDAttente, type LigneDAttente } from '../../shared/attente-du-tour'
import { redigerTexte } from '../../shared/trace-redact'
import { masquerValeurs } from '../app/coffre-cles'
import { couperCommande, MODELES_A_COMMANDE_COUPABLE } from './couper-commande'
import { agirPermis } from './interrupteur-attentes'
import {
  dossierDesAttentes,
  enregistrerLesAttentes,
  noterObservation,
  oublierLesAttentes,
  purgerLesVieillesFiches,
  type AppelSuivi,
  type AttentesEnregistrees,
  type Observation
} from './memoire-des-attentes'
import { GestesExternes } from './gestes-externes'
import {
  lanceDesTests,
  nomCourt,
  nomDuModele,
  phraseDAttente,
  phraseDuTravailInvisible
} from './phrase-attente'
import { REGLAGES_ATTENTES, type ReglagesAttentes } from './reglages-attentes'
import type { SilenceDuModele } from './relancer-modele'
import { signesDeLaLigne, type Signe, type TravailInvisible } from './signes-du-flux'
import { sonde as sondeDeLApp, type Sonde } from './sonde-processus'
import {
  fautIlSonder,
  jugerAttente,
  noterAvancement,
  noterFin,
  noterMesure,
  nouvelleAttente,
  type Attente,
  type EtatAttente,
  type VerdictAttente
} from './verdict-attente'

/**
 * SUIT LES ATTENTES D'UN APPEL À UN MODÈLE, du lancement du CLI à sa fin : lit son flux, juge toutes
 * les 5 s, dit au fil qui on attend, et note ce que l'app aurait coupé.
 *
 * LUI-MÊME N'ARRÊTE RIEN : il passe la main à celui qui sait agir (`couper-commande.ts` pour une
 * commande figée).
 */

const PAS_MS = 5_000
/** En dessous, une attente est ordinaire : la dire ferait clignoter la ligne à chaque commande. */
const AVANT_DE_DIRE_MS = 25_000
/**
 * Claude détaille son flux : on sait qu'il travaille même quand le fil n'a rien à montrer. Un bloc
 * vide passe vite pour une panne, il se dit donc bien plus tôt.
 */
const AVANT_DE_DIRE_L_INVISIBLE_MS = 6_000
const DETAILLE_SON_FLUX = 'claude'
/** La phrase vieillit au plus à ce rythme ; un changement d'état, lui, part aussitôt. */
const ENTRE_DEUX_PHRASES_MS = 30_000
/** L'heure du dernier vrai signe doit survivre à un redémarrage, pas seulement les ouvertures. */
const ENTRE_DEUX_ECRITURES_MS = 30_000
const MODELE = 'modele'
const OUVERTES_ENSEMBLE_MS = 5_000
const ESSAIS_PAR_SILENCE = 3
const TROP_LONG_POUR_UNE_LIGNE = 64 * 1024 * 1024

interface Ouverte {
  attente: Attente
  parent?: string
  verdict?: VerdictAttente
  precision?: string
  sondeEnCours?: boolean
  /** Le CLI a rendu la main au modèle sans attendre sa fin : elle ne retient plus personne. */
  laisseeTourner?: boolean
  coupureEnCours?: boolean
  /** Tentatives faites pour ce silence : une sonde qui échoue une fois ne condamne pas la suite. */
  essais?: { silence: string; nombre: number }
}

export interface OptionsDuSuivi extends AppelSuivi {
  /** Identifie l'appel, et retrouve ses attentes après un redémarrage. */
  cle: string
  /** Reçoit la ligne d'attente à afficher. */
  emettre: (ligne: string) => void
  /**
   * Le modèle ne répondra plus (`relancer-modele.ts`), réglage allumé : dit une seule fois, à
   * l'appelant d'arrêter son programme et de finir l'appel.
   */
  agir?: (silence: SilenceDuModele) => void
  /** Les attentes d'avant un redémarrage. */
  reprises?: AttentesEnregistrees
  /** Dossier du tour, pour lire les scripts lancés par un chemin relatif. */
  dossierDuTour?: string
  /** Pour les tests. */
  couper?: typeof couperCommande
  horloge?: () => number
  sonde?: Sonde
  dossier?: string
  pasMs?: number
  reglages?: ReglagesAttentes
}

export interface SuiviDesAttentes {
  /** Un morceau de la sortie du CLI, coupé n'importe où. */
  lire(texte: string): void
  /** Une ligne entière. `enDirect` faux : écrite avant la reprise, son heure est inconnue. */
  lireLigne(ligne: string, enDirect?: boolean): void
  /**
   * Ce suivi a-t-il regardé depuis la dernière question, sans laisser un silence sans suite ? Faux dès
   * qu'il est éteint, en panne, ou qu'il ne peut rien contre ce qu'il voit : le filet de l'adaptateur
   * reprend alors la main. Compté en regards, pas en heures : une mise en veille n'est pas une panne.
   */
  couvre(): boolean
  arreter(): void
}

const GRAVITE: Record<EtatAttente, number> = {
  mort: 0,
  fige: 1,
  inconnu: 2,
  avance: 3,
  'attente-legitime': 3
}

/** Une seule purge par lancement de l'app. */
let purgeFaite = false

export function suivreLesAttentes(options: OptionsDuSuivi): SuiviDesAttentes {
  const {
    cle,
    provider,
    emettre,
    reprises,
    horloge = Date.now,
    sonde = sondeDeLApp,
    dossier = dossierDesAttentes(),
    dossierDuTour,
    couper = couperCommande,
    reglages = REGLAGES_ATTENTES
  } = options
  const appel: AppelSuivi = {
    provider,
    pidCli: options.pidCli ?? reprises?.pidCli,
    fil: options.fil ?? reprises?.fil,
    ...((options.relance ?? reprises?.relance) ? { relance: true } : {})
  }
  const pasMs = options.pasMs ?? PAS_MS
  const { agir } = options
  const gestes = new GestesExternes()
  let agi = false
  let regardeSansReste = false
  let dernierSigneA = horloge()
  let cliVuVivantA = horloge()
  let regardeA = horloge()
  const ouvertes = new Map<string, Ouverte>()
  const notees = new Set<string>()
  /** Dernière fois que le modèle a montré quelque chose, et ce qu'il fait sans le montrer. */
  let vuA = horloge()
  let invisible: { outil?: string; caracteres: number } | undefined
  let affichee: (LigneDAttente & { a: number }) | undefined
  let reste = ''
  let arrete = false
  let aEnregistrer = true
  let enregistreA = 0

  const attendreLeModele = (): void => {
    vuA = horloge()
    invisible = undefined
    const id = `${cle}:${MODELE}`
    ouvertes.set(MODELE, {
      attente: nouvelleAttente({ id, qui: 'modele', nom: nomDuModele(provider) }, horloge())
    })
  }
  const auPremierPlan = (): Array<[string, Ouverte]> =>
    [...ouvertes].filter(([id, o]) => id !== MODELE && !o.attente.enArrierePlan)

  for (const { parent, ...attente } of reprises?.attentes ?? []) {
    ouvertes.set(attente.id.slice(cle.length + 1), { attente, parent })
  }
  if (ouvertes.size === 0) attendreLeModele()

  /** Une commande de premier plan est attendue seule : le modèle ne travaille pas pendant ce temps. */
  function accorderLeModele(): void {
    if (auPremierPlan().length > 0) ouvertes.delete(MODELE)
    else if (!ouvertes.has(MODELE)) attendreLeModele()
  }

  function noterLeModele(travail: TravailInvisible | undefined, maintenant: number): void {
    if (!travail) {
      vuA = maintenant
      invisible = undefined
    } else if (travail.quoi === 'pensee') invisible = { caracteres: 0 }
    else if (travail.quoi === 'outil') invisible = { outil: travail.nom, caracteres: 0 }
    else if (invisible) invisible.caracteres += travail.caracteres
  }

  /** Le modèle travaille ou démarre, et le fil n'en montre rien depuis quelques secondes. */
  function travailInvisible(maintenant: number): string | undefined {
    const modele = ouvertes.get(MODELE)?.attente
    if (provider !== DETAILLE_SON_FLUX || !modele || modele.fin) return undefined
    if (modele.dernierAvancement.nature === 'reprise') return undefined
    if (maintenant - vuA < AVANT_DE_DIRE_L_INVISIBLE_MS) return undefined
    // Plus aucun signe : ce n'est plus du travail, la phrase d'attente ordinaire prend le relais.
    if (maintenant - modele.dernierAvancement.a >= AVANT_DE_DIRE_MS) return undefined
    return phraseDuTravailInvisible(nomDuModele(provider), invisible)
  }

  /** Codex rend la main au modèle après 10 s : s'il reparle, la commande tourne sans être attendue. */
  function noterLaisseeTourner(signe: Signe, maintenant: number): void {
    if (provider !== 'codex' || (signe.type !== 'ouvre' && signe.type !== 'avance')) return
    if (signe.type === 'avance' && signe.id) return
    for (const [id, ouverte] of auPremierPlan()) {
      // Deux commandes demandées ensemble s'ouvrent à la suite : ce n'est pas le modèle qui reparle.
      const ensemble =
        signe.type === 'ouvre' &&
        (signe.id === id || maintenant - ouverte.attente.depuis < OUVERTES_ENSEMBLE_MS)
      if (!ensemble) ouverte.laisseeTourner = true
    }
  }

  function recevoir(signe: Signe, enDirect: boolean): void {
    const maintenant = horloge()
    noterLaisseeTourner(signe, maintenant)
    gestes.recevoir(signe)
    if (enDirect && signe.type !== 'battement') dernierSigneA = maintenant
    switch (signe.type) {
      case 'ouvre': {
        // Annoncée deux fois (étape d'agy réémise) : c'est la même attente, pas une nouvelle.
        if (ouvertes.has(signe.id)) return
        const { qui, enArrierePlan, parent } = signe
        // Le nom part au fil et sur le disque : une clé tapée dans la commande n'y va pas.
        const nom = redigerTexte(masquerValeurs(signe.nom)).slice(0, 2_000)
        ouvertes.set(signe.id, {
          attente: nouvelleAttente(
            {
              id: `${cle}:${signe.id}`,
              qui,
              nom,
              ...(enArrierePlan ? { enArrierePlan } : {}),
              ...(dossierDuTour ? { dossier: dossierDuTour } : {})
            },
            maintenant
          ),
          ...(parent ? { parent } : {})
        })
        accorderLeModele()
        aEnregistrer = true
        return
      }
      case 'ferme':
        if (!ouvertes.delete(signe.id)) return
        accorderLeModele()
        aEnregistrer = true
        return
      case 'avance': {
        const id = signe.id ?? MODELE
        const ouverte = ouvertes.get(id)
        if (!ouverte) return
        if (id === MODELE && enDirect)
          // Pendant une nouvelle tentative annoncée, sa propre ligne le dit déjà.
          noterLeModele(signe.invisible, maintenant + (signe.patienceMs ?? 0))
        // Il reparle après sa fin (une tâche de fond l'a réveillé) : c'est une nouvelle attente.
        if (ouverte.attente.fin) attendreLeModele()
        else if (enDirect)
          ouverte.attente = noterAvancement(
            ouverte.attente,
            maintenant,
            undefined,
            signe.patienceMs
          )
        return
      }
      case 'fini': {
        for (const [id] of auPremierPlan()) ouvertes.delete(id)
        if (!ouvertes.has(MODELE)) attendreLeModele()
        const modele = ouvertes.get(MODELE)!
        modele.attente = noterFin(modele.attente, 'resultat-ecrit', maintenant)
        aEnregistrer = true
        return
      }
      case 'battement':
        // « Bash en cours - 9 min » vient de s'afficher : l'attente reprend sa place dessus.
        if (affichee) emettre(ligneDAttente(affichee))
    }
  }

  async function sonder(id: string, ouverte: Ouverte): Promise<void> {
    const { attente } = ouverte
    if (ouverte.sondeEnCours || attente.qui !== 'commande' || attente.enArrierePlan) return
    if (horloge() - attente.dernierSigne < reglages.silenceAvantSondeMs) return
    ouverte.sondeEnCours = true
    try {
      if (!attente.processus && appel.pidCli) {
        // Claude lance ses commandes dans l'ordre : le shell occupé est celui de la plus ancienne.
        // Une tâche de fond n'y compte pas : elle ne retient personne.
        const commandes = [...ouvertes.values()].filter((o) => o.attente.qui === 'commande')
        const premiere = commandes.find((o) => !o.attente.enArrierePlan)
        const cherchee = {
          commande: attente.nom,
          depuis: attente.depuis,
          seule: premiere === ouverte,
          fonds: commandes.filter((o) => o.attente.enArrierePlan).length
        }
        const pid = await sonde.localiser(appel.pidCli, cherchee, reglages)
        if (pid === null || ouvertes.get(id) !== ouverte) return
        ouverte.attente = { ...ouverte.attente, processus: { pid, noteA: horloge() } }
        aEnregistrer = true
      }
      if (!fautIlSonder(ouverte.attente, horloge(), reglages)) return
      const mesure = await sonde.sonderSiMuette(ouverte.attente, horloge, reglages)
      if (mesure) ouverte.attente = noterMesure(ouverte.attente, mesure, reglages)
    } finally {
      ouverte.sondeEnCours = false
    }
  }

  function observationDe(
    { etat, motif, attente }: VerdictAttente,
    maintenant: number
  ): Observation {
    const mesure = attente.derniereMesure
    return {
      a: maintenant,
      appel: cle,
      ...appel,
      qui: attente.qui,
      nom: attente.nom.slice(0, 300),
      depuis: attente.depuis,
      dernierAvancement: attente.dernierAvancement,
      etat,
      motif,
      auraitCoupe:
        etat === 'inconnu'
          ? 'rien'
          : attente.qui === 'commande'
            ? 'la commande et ses programmes'
            : `l'appel à ${nomDuModele(provider)}`,
      signaux: {
        silenceMs: maintenant - attente.dernierAvancement.a,
        ...(attente.processus ? { pid: attente.processus.pid } : {}),
        ...(mesure && 'echec' in mesure ? { sonde: mesure.echec } : {}),
        ...(mesure && !('echec' in mesure)
          ? { processus: mesure.processus.map((p) => p.nom), connexions: mesure.connexions }
          : {})
      }
    }
  }

  function noter(ouverte: Ouverte, verdict: VerdictAttente, maintenant: number): void {
    const { etat } = verdict
    if (etat !== 'fige' && etat !== 'mort' && etat !== 'inconnu') return
    const deja = `${verdict.cle}:${etat}`
    if (!dossier || ouverte.precision || notees.has(deja)) return
    notees.add(deja)
    void noterObservation(dossier, {
      ...observationDe(verdict, maintenant),
      ...(ouverte.laisseeTourner ? { auraitCoupe: 'rien' } : {})
    })
  }

  async function rendreLaMain(
    id: string,
    ouverte: Ouverte,
    verdict: VerdictAttente
  ): Promise<void> {
    const { attente, etat, cle: silence } = verdict
    if (etat !== 'fige' || attente.qui !== 'commande' || ouverte.precision) return
    if (ouverte.laisseeTourner || ouverte.coupureEnCours) return
    const nombre = ouverte.essais?.silence === silence ? ouverte.essais.nombre : 0
    if (nombre >= ESSAIS_PAR_SILENCE) return
    if (!MODELES_A_COMMANDE_COUPABLE.has(provider) || !agirPermis(dossier)) return
    ouverte.coupureEnCours = true
    ouverte.essais = { silence, nombre: nombre + 1 }
    try {
      const { pidCli, fil } = appel
      const annulee = (): boolean => arrete || ouvertes.get(id) !== ouverte
      const coupure = await couper({ attente, pidCli, fil, annulee })
      if (coupure.faite) {
        ouverte.essais.nombre = ESSAIS_PAR_SILENCE
        const phrase = `Commande figée arrêtée (${nomCourt(attente.nom)}), l'agent reprend la main`
        affichee = { etat, phrase, a: horloge() }
        emettre(ligneDAttente(affichee))
      }
      if (dossier) {
        void noterObservation(dossier, {
          ...observationDe(verdict, horloge()),
          coupure: coupure.faite
            ? `${coupure.arretes} processus arrêtés, agent prévenu : ${coupure.prevenu}`
            : `refusée : ${coupure.refus}`
        })
      }
    } finally {
      ouverte.coupureEnCours = false
    }
  }

  /** Celle qui explique le mieux le silence : la plus grave, puis la plus ancienne. */
  function aDire(maintenant: number): Ouverte | undefined {
    const parents = new Set([...ouvertes.values()].map((o) => o.parent))
    // Sans programme à elle, elle fait sans doute la queue derrière sa voisine : c'est la voisine qu'on attend.
    const enFile = (ouverte: Ouverte): boolean =>
      ouverte.attente.qui === 'commande' &&
      !ouverte.attente.processus &&
      auPremierPlan().find(
        ([, o]) => o.attente.qui === 'commande' && o.parent === ouverte.parent
      )?.[1] !== ouverte
    const fini = ouvertes.get(MODELE)?.attente.fin !== undefined
    const fonds = [...ouvertes.values()].filter((o) => o.attente.enArrierePlan)
    const candidates =
      // Le modèle a répondu mais une tâche de fond tourne : c'est elle que le tour attend.
      fini && fonds.length > 0
        ? fonds
        : [...ouvertes].flatMap(([id, o]) =>
            o.attente.enArrierePlan || parents.has(id) || enFile(o) ? [] : [o]
          )
    return candidates
      .filter(({ attente }) => {
        // Un modèle qui écrit n'est pas une attente, même s'il écrit depuis longtemps.
        const depuis = attente.fin
          ? attente.fin.a
          : attente.qui === 'modele'
            ? attente.dernierAvancement.a
            : attente.depuis
        return maintenant - depuis >= AVANT_DE_DIRE_MS
      })
      .sort(
        (x, y) =>
          GRAVITE[x.verdict!.etat] - GRAVITE[y.verdict!.etat] || x.attente.depuis - y.attente.depuis
      )[0]
  }

  function dire(maintenant: number): void {
    const ouverte = aDire(maintenant)
    const travail = ouverte ? undefined : travailInvisible(maintenant)
    if (travail) {
      if (affichee?.phrase === travail) return
      affichee = { etat: 'avance', phrase: travail, a: maintenant }
      emettre(ligneDAttente(affichee))
      return
    }
    if (!ouverte) {
      if (affichee) emettre(ligneDAttente({ etat: 'finie', phrase: '' }))
      affichee = undefined
      return
    }
    const { etat, phrase } = phraseDAttente(ouverte.verdict!, maintenant, ouverte.precision)
    if (affichee?.etat === etat) {
      if (affichee.phrase === phrase || maintenant - affichee.a < ENTRE_DEUX_PHRASES_MS) return
    }
    affichee = { etat, phrase, a: maintenant }
    emettre(ligneDAttente({ etat, phrase }))
  }

  /** Pourquoi plus rien ne viendra du modèle ; `undefined` au moindre doute. */
  function silenceSansRetour(maintenant: number): SilenceDuModele['cause'] | undefined {
    const modele = ouvertes.get(MODELE)
    const fini = modele?.attente.fin !== undefined
    const enVeille = maintenant - regardeA > reglages.sautHorlogeMs || maintenant < regardeA
    regardeA = maintenant
    const vivant = appel.pidCli ? sonde.cliVivant?.(appel.pidCli) : undefined
    if (vivant !== false || enVeille) cliVuVivantA = maintenant
    // Compté depuis la dernière fois où il vivait : jamais plus de 30 s après sa vraie mort.
    else if (maintenant - Math.max(cliVuVivantA, dernierSigneA) >= reglages.processusMortMs)
      return fini ? 'resultat-ecrit' : 'processus-mort'
    // Une tâche de fond réveillera le modèle : c'est elle que le tour attend.
    if (!modele || [...ouvertes.values()].some((o) => o.attente.enArrierePlan)) return undefined
    const { fin, dernierSigne } = modele.attente
    if (!fin) return modele.verdict?.etat === 'fige' ? 'modele-muet' : undefined
    // Un regard d'avance : au regard suivant, les 30 s seraient dépassées.
    return maintenant - Math.max(fin.a, dernierSigne) >= reglages.processusMortMs - pasMs
      ? 'resultat-ecrit'
      : undefined
  }

  function agirSIlLeFaut(maintenant: number): void {
    if (!agir || agi || !agirPermis(dossier)) return
    const cause = silenceSansRetour(maintenant)
    if (!cause) return
    agi = true
    const muetDepuis = ouvertes.get(MODELE)?.attente.dernierAvancement.a ?? dernierSigneA
    agir({
      cause,
      silenceMs: maintenant - muetDepuis,
      gestes: gestes.nonConfirmes(),
      ...(appel.relance ? { dejaRelance: true } : {})
    })
  }

  /** Un silence que ce suivi constate et ne peut plus résoudre lui-même. */
  const sansSuite = ({ attente, verdict, precision, essais, coupureEnCours }: Ouverte): boolean => {
    const etat = verdict?.etat
    if (attente.enArrierePlan || precision) return false
    if (attente.qui !== 'commande') return etat === 'fige'
    if (etat === 'mort') return true
    const peutCouper =
      MODELES_A_COMMANDE_COUPABLE.has(provider) && (essais?.nombre ?? 0) < ESSAIS_PAR_SILENCE
    return etat === 'fige' && !coupureEnCours && !peutCouper
  }

  function regarder(): void {
    if (arrete) return
    // Un regard qui échoue en route ne couvre rien.
    regardeSansReste = false
    const maintenant = horloge()
    for (const [id, ouverte] of ouvertes) {
      const { attente } = ouverte
      // La file des tests du poste n'est pas un blocage : elle dit elle-même qui attend son tour.
      ouverte.precision =
        attente.qui === 'commande' &&
        maintenant - attente.depuis >= AVANT_DE_DIRE_MS &&
        lanceDesTests(attente.nom)
          ? (attenteDeLaCommande(appel.fil, attente.nom) ?? undefined)
          : undefined
      const verdict = jugerAttente(attente, maintenant, reglages)
      ouverte.attente = verdict.attente
      ouverte.verdict = verdict
      noter(ouverte, verdict, maintenant)
      void rendreLaMain(id, ouverte, verdict).catch((erreur: unknown) =>
        console.warn('[attentes] coupure manquée', erreur)
      )
      void sonder(id, ouverte).catch(() => undefined)
    }
    dire(maintenant)
    agirSIlLeFaut(maintenant)
    regardeSansReste =
      agir !== undefined && !agi && agirPermis(dossier) && ![...ouvertes.values()].some(sansSuite)
    if (arrete) return
    if (dossier && (aEnregistrer || maintenant - enregistreA >= ENTRE_DEUX_ECRITURES_MS)) {
      aEnregistrer = false
      enregistreA = maintenant
      void enregistrerLesAttentes(dossier, cle, {
        ...appel,
        attentes: [...ouvertes.values()].map(({ attente, parent }) => ({
          ...attente,
          ...(parent ? { parent } : {})
        }))
      })
    }
  }

  if (dossier && !purgeFaite) {
    purgeFaite = true
    void purgerLesVieillesFiches(dossier, horloge())
  }
  const minuteur = setInterval(() => {
    try {
      regarder()
    } catch (erreur) {
      // Un affichage de confort ne fait jamais tomber le tour qu'il observe.
      console.warn('[attentes] regard manqué', erreur)
    }
  }, pasMs)
  minuteur.unref?.()

  const lireLigne = (ligne: string, enDirect = true): void => {
    if (arrete) return
    for (const signe of signesDeLaLigne(provider, ligne)) recevoir(signe, enDirect)
  }
  return {
    lire(texte) {
      if (arrete) return
      const lignes = (reste + texte).split('\n')
      reste = lignes.pop() ?? ''
      if (reste.length > TROP_LONG_POUR_UNE_LIGNE) reste = ''
      for (const ligne of lignes) lireLigne(ligne)
    },
    lireLigne,
    couvre() {
      const couvert = regardeSansReste && !arrete
      regardeSansReste = false
      return couvert
    },
    arreter() {
      if (arrete) return
      arrete = true
      clearInterval(minuteur)
      if (dossier) void oublierLesAttentes(dossier, cle)
    }
  }
}
