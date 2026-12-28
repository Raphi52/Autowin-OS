import { attenteDeLaCommande } from '../../../scripts/places-de-tests.mjs'
import { ligneDAttente, type LigneDAttente } from '../../shared/attente-du-tour'
import { redigerTexte } from '../../shared/trace-redact'
import { masquerValeurs } from '../app/coffre-cles'
import {
  dossierDesAttentes,
  enregistrerLesAttentes,
  noterObservation,
  oublierLesAttentes,
  purgerLesVieillesFiches,
  type AppelSuivi,
  type AttentesEnregistrees
} from './memoire-des-attentes'
import {
  lanceDesTests,
  nomDuModele,
  phraseDAttente,
  phraseDuTravailInvisible
} from './phrase-attente'
import { REGLAGES_ATTENTES, type ReglagesAttentes } from './reglages-attentes'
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
 * IL OBSERVE SEULEMENT : rien ici n'arrête, ne relance ni ne prolonge quoi que ce soit.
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
const TROP_LONG_POUR_UNE_LIGNE = 64 * 1024 * 1024

interface Ouverte {
  attente: Attente
  parent?: string
  verdict?: VerdictAttente
  precision?: string
  sondeEnCours?: boolean
}

export interface OptionsDuSuivi extends AppelSuivi {
  /** Identifie l'appel, et retrouve ses attentes après un redémarrage. */
  cle: string
  /** Reçoit la ligne d'attente à afficher. */
  emettre: (ligne: string) => void
  /** Les attentes d'avant un redémarrage. */
  reprises?: AttentesEnregistrees
  /** Pour les tests. */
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
    reglages = REGLAGES_ATTENTES
  } = options
  const appel: AppelSuivi = {
    provider,
    pidCli: options.pidCli ?? reprises?.pidCli,
    fil: options.fil ?? reprises?.fil
  }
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

  function recevoir(signe: Signe, enDirect: boolean): void {
    const maintenant = horloge()
    switch (signe.type) {
      case 'ouvre': {
        // Annoncée deux fois (étape d'agy réémise) : c'est la même attente, pas une nouvelle.
        if (ouvertes.has(signe.id)) return
        const { qui, enArrierePlan, parent } = signe
        // Le nom part au fil et sur le disque : une clé tapée dans la commande n'y va pas.
        const nom = redigerTexte(masquerValeurs(signe.nom)).slice(0, 2_000)
        ouvertes.set(signe.id, {
          attente: nouvelleAttente(
            { id: `${cle}:${signe.id}`, qui, nom, ...(enArrierePlan ? { enArrierePlan } : {}) },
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
        if (id === MODELE && enDirect) noterLeModele(signe.invisible, maintenant)
        // Il reparle après sa fin (une tâche de fond l'a réveillé) : c'est une nouvelle attente.
        if (ouverte.attente.fin) attendreLeModele()
        else if (enDirect) ouverte.attente = noterAvancement(ouverte.attente, maintenant)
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
        const seule =
          [...ouvertes.values()].filter((o) => o.attente.qui === 'commande').length === 1
        const pid = await sonde.localiser(appel.pidCli, attente.nom, seule, reglages)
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

  function noter(ouverte: Ouverte, verdict: VerdictAttente, maintenant: number): void {
    const { etat, motif, attente } = verdict
    if (etat !== 'fige' && etat !== 'mort' && etat !== 'inconnu') return
    const deja = `${verdict.cle}:${etat}`
    if (!dossier || ouverte.precision || notees.has(deja)) return
    notees.add(deja)
    const mesure = attente.derniereMesure
    void noterObservation(dossier, {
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
    })
  }

  /** Celle qui explique le mieux le silence : la plus grave, puis la plus ancienne. */
  function aDire(maintenant: number): Ouverte | undefined {
    const parents = new Set([...ouvertes.values()].map((o) => o.parent))
    const fini = ouvertes.get(MODELE)?.attente.fin !== undefined
    const fonds = [...ouvertes.values()].filter((o) => o.attente.enArrierePlan)
    const candidates =
      // Le modèle a répondu mais une tâche de fond tourne : c'est elle que le tour attend.
      fini && fonds.length > 0
        ? fonds
        : [...ouvertes].flatMap(([id, o]) =>
            o.attente.enArrierePlan || parents.has(id) ? [] : [o]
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

  function regarder(): void {
    if (arrete) return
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
      void sonder(id, ouverte).catch(() => undefined)
    }
    dire(maintenant)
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
  }, options.pasMs ?? PAS_MS)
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
    arreter() {
      if (arrete) return
      arrete = true
      clearInterval(minuteur)
      if (dossier) void oublierLesAttentes(dossier, cle)
    }
  }
}
