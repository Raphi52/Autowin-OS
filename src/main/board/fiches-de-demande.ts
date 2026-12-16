/**
 * LES RUN.md LÉGERS — une fiche par nouvelle demande (2026-11-01).
 *
 * Demande : « fais écrire par l'app un RUN.md léger à chaque nouvelle demande, à la fin du tour et
 * sans appel au modèle, avec les suites ajoutées au même fichier ». Mesuré le même jour : 33 fils
 * sur 330 avaient un RUN.md, parce que seul un run lancé en créait un.
 *
 * TROIS CHOIX, CHACUN CONTRE UN PIÈGE :
 *  - Un dossier À PART, `demandes/`, jamais `runs/` : sept lecteurs parcourent `runs/<fil>/` (tableau
 *    des runs, clôture des runs ouverts, nettoyage, mémoire des runs, contrat du fil, Kaizen…) et
 *    prendraient une fiche pour un vrai run, ouvert ou bloqué.
 *  - L'état vient de `demandesDuFil`, le calcul du Board : jamais un avis de l'agent. Le classement
 *    nouvelle demande / suite vient de la ligne `AUTOWIN_BESOIN_V1` déjà relevée par le journal.
 *  - Le texte s'AJOUTE en fin de fichier ; seules `status:` et `maj:` de l'en-tête sont réécrites.
 *    Rien ne relit donc le texte de l'utilisateur, qui peut contenir n'importe quel titre Markdown.
 *
 * `index.jsonl` (une ligne par tour, sans aucun texte) dit quelle fiche porte quel message. C'est la
 * liste courte qui évite d'ouvrir chaque RUN.md, et ce que `ecarts-des-fiches.ts` compare au Board.
 *
 * Tout passe par une seule file : deux fins de tour simultanées peuvent viser la même fiche
 * (`suite conv-NNN`). FAIL-OPEN : un échec ne touche jamais la réponse (appelant, `index.ts`).
 *
 * UNE BRANCHE DU FIL (« façon 1/3 », « revenir à ce tour ») recopie ses demandes sous des identifiants
 * neufs, et aucun tour ne finit dessus dans la branche : sans `rattacherLaBranche`, elles restaient
 * sans fiche (les 3 seuls « sans fiche » de `ecarts.json`, à 1427). Une ligne
 * `copie` les fait pointer sur la fiche d'origine, sans rien écrire dans son RUN.md.
 */
import { constants, type Stats } from 'node:fs'
import { appendFile, copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { LIBELLES_STATUT } from '../../renderer/src/components/carte-du-fil'
import { MOTIFS_ARRET_DU_TOUR, type MotifArretDuTour } from '../../shared/arret-par-stop'
import {
  STATUTS_DEMANDE,
  type DemandeDeLaCarte,
  type StatutDemande
} from '../../shared/carte-des-besoins'
import type { FicheDeDemande, FichesDesDemandes } from '../../shared/fiche-de-demande'
import type { LigneBesoin } from '../../shared/ligne-besoin'
import { demandesDuFil, type ConversationPourLaCarte } from './carte-des-besoins'
import type { ArriveeDuTour } from './arrivee-sur-main'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier, deposerFichier, depotEnCours } from '../gel/ecriture-hors-fil'
import { cleDuJournal, type EvenementDuJournal } from './journal-des-besoins'
import { slugify } from '../runs/conv-runs'

export const DOSSIER_DES_FICHES = 'demandes'
export const INDEX_DES_FICHES = 'index.jsonl'

/** `declare` : l'agent l'a dit. `deduit` : sa ligne manque (9 % des tours) ou ne trouve pas de fiche. */
export type ClassementDeLaFiche = 'declare' | 'deduit'

export interface LigneDeFiche {
  v: 1
  ts: number
  /** Le RUN.md, relatif à `demandes/`, toujours avec des `/`. */
  fiche: string
  conversationId: string
  messageId: string
  /** Heure du message de l'utilisateur : le Board n'est comparé qu'à partir de la première. */
  demandeLe?: number
  /** `copie` : la demande recopiée dans une branche du fil, qui pointe sur la fiche d'origine. */
  role: 'besoin' | 'suite' | 'copie'
  classement: ClassementDeLaFiche
  etat: StatutDemande
  constat: string
  /** Motif réel d'arrêt quand le tour s'est interrompu ou a échoué avant la fin. */
  motifArret?: MotifArretDuTour
}

interface RetraitDuFil {
  v: 1
  ts: number
  retraitDuFil: string
  /**
   * Les fiches du fil retiré qu'un AUTRE fil a nourries (une suite, une copie de branche) : elles
   * restent sur le disque, avec les lignes de cet autre fil. Absent sur les retraits
   * écrits avant : leurs fiches sont parties du disque, leurs lignes partent donc aussi.
   */
  fichesGardees?: string[]
}

export interface IndexDesFiches {
  parMessage: Map<string, LigneDeFiche>
  /** La dernière fiche que chaque fil a nourrie : c'est là que sa prochaine suite s'ajoute. */
  ficheDuFil: Map<string, string>
  dateDuFil: Map<string, number>
}

const dateDeLaDemande = (ligne: LigneDeFiche): number => ligne.demandeLe ?? ligne.ts

export function debutDesFiches(lignes: Iterable<LigneDeFiche>): number | null {
  let debut = Infinity
  for (const ligne of lignes) debut = Math.min(debut, dateDeLaDemande(ligne))
  return Number.isFinite(debut) ? debut : null
}

export interface TourPourLaFiche {
  evenement: Pick<
    EvenementDuJournal,
    'conversationId' | 'messageId' | 'demandeLe' | 'demandeur' | 'besoin'
  >
  conversation: ConversationPourLaCarte | undefined
}

/** Un identifiant de fil devient un nom de dossier : rien qui puisse sortir de `demandes/`. */
const FIL_LISIBLE = /^[\w-]+$/u

function appliquer(index: IndexDesFiches, ligne: LigneDeFiche | RetraitDuFil): void {
  if ('retraitDuFil' in ligne) {
    const fil = ligne.retraitDuFil
    const gardees = new Set(ligne.fichesGardees ?? [])
    const effacee = (fiche: string): boolean => fiche.startsWith(`${fil}/`) && !gardees.has(fiche)
    const partie = (l: LigneDeFiche): boolean => l.conversationId === fil || effacee(l.fiche)
    for (const [cle, l] of index.parMessage) if (partie(l)) index.parMessage.delete(cle)
    index.ficheDuFil.delete(fil)
    index.dateDuFil.delete(fil)
    for (const [autre, fiche] of index.ficheDuFil) {
      if (!effacee(fiche)) continue
      index.ficheDuFil.delete(autre)
      index.dateDuFil.delete(autre)
    }
    return
  }
  const cle = cleDuJournal(ligne.conversationId, ligne.messageId)
  const dejaRangee = index.parMessage.has(cle)
  index.parMessage.set(cle, ligne)
  // Un message déjà rangé ne déplace pas la fiche du fil : son état mis à jour après coup peut venir
  // d'une fiche ancienne, et la suite du fil doit rejoindre la plus récente, pas celle-là.
  // fix-ok: cause mesurée — appliquer() faisait de chaque ligne la fiche courante du fil ; resynchroniser
  // met à jour une fiche ancienne et détournait la suite vers elle (test « ne détourne pas la suite du fil »).
  if (dejaRangee && ligne.role !== 'copie') return
  // Une copie rattachée APRÈS coup (branche née) ne détourne pas la suite d'une
  // branche qui a déjà sa propre fiche ; tant qu'elle n'en a pas, la dernière copie l'emporte.
  if (ligne.role === 'copie') {
    const fil = ligne.conversationId
    for (const autre of index.parMessage.values())
      if (autre.conversationId === fil && autre.role !== 'copie') return
  }
  // Une demande ancienne rattrapée aujourd'hui reste ancienne, même à la relecture du journal.
  const date = dateDeLaDemande(ligne)
  if (date < (index.dateDuFil.get(ligne.conversationId) ?? -Infinity)) return
  index.dateDuFil.set(ligne.conversationId, date)
  index.ficheDuFil.set(ligne.conversationId, ligne.fiche)
}

function estLigne(valeur: unknown): valeur is LigneDeFiche | RetraitDuFil {
  if (!valeur || typeof valeur !== 'object') return false
  const l = valeur as Partial<LigneDeFiche & RetraitDuFil>
  if (l.v !== 1) return false
  return (
    typeof l.retraitDuFil === 'string' ||
    (typeof l.fiche === 'string' &&
      typeof l.conversationId === 'string' &&
      typeof l.messageId === 'string')
  )
}

/** Relit l'index ligne à ligne ; une ligne abîmée (écriture coupée) est sautée, pas fatale. */
export function lireIndexDesFiches(texte: string): IndexDesFiches {
  const index: IndexDesFiches = {
    parMessage: new Map(),
    ficheDuFil: new Map(),
    dateDuFil: new Map()
  }
  for (const ligne of texte.split('\n')) {
    if (!ligne.trim()) continue
    try {
      const valeur: unknown = JSON.parse(ligne)
      if (estLigne(valeur)) appliquer(index, valeur)
    } catch {
      // Écriture coupée par un arrêt brutal : les lignes suivantes restent bonnes.
    }
  }
  return index
}

/**
 * Où ranger une demande pas encore rangée. Une suite sans fiche (fil plus ancien que ce module) et
 * une ligne de besoin absente ne sont jamais perdues : elles ouvrent ou rejoignent une fiche, marquée
 * `deduit` pour que la mesure les compte.
 */
export function placerLaDemande(
  besoin: LigneBesoin | null,
  conversationId: string,
  index: Pick<IndexDesFiches, 'ficheDuFil'>
): { fiche?: string; classement: ClassementDeLaFiche } {
  if (besoin?.nature === 'nouveau') return { classement: 'declare' }
  const visee = besoin?.de ? index.ficheDuFil.get(besoin.de) : undefined
  const fiche = visee ?? index.ficheDuFil.get(conversationId)
  if (!fiche) return { classement: 'deduit' }
  const annoncee = besoin?.nature === 'suite' && (!besoin.de || visee !== undefined)
  return { fiche, classement: annoncee ? 'declare' : 'deduit' }
}

/** Ce que `fork()` du store note sur une branche : le fil et le message d'où elle part. */
export type BranchePourLaFiche = ConversationPourLaCarte & {
  forkedFrom?: { conversationId: string; messageId: string }
}

/**
 * Les messages qu'une branche a recopiés de sa source : identifiant dans la branche → dans la source.
 * `fork()` recopie dans l'ordre jusqu'au message d'origine inclus et ne change que les identifiants :
 * chaque paire a donc le même rôle et la même heure, et chaque DEMANDE le même texte. Au moindre écart
 * (fil réécrit depuis), rien n'est apparié : une demande sans fiche vaut mieux qu'une fiche fausse.
 *
 * Le texte d'une RÉPONSE n'est pas comparé : une branche née pendant que la source
 * répondait encore garde la réponse coupée, que la source finit ensuite (109
 * caractères de parties contre 4 211). Le rôle et l'heure suffisent à la reconnaître.
 */
export function messagesRecopies(
  branche: BranchePourLaFiche,
  source: ConversationPourLaCarte
): Map<string, string> {
  const aucun = new Map<string, string>()
  const origine = branche.forkedFrom
  if (!origine || origine.conversationId !== source.id) return aucun
  const coupe = source.messages.findIndex((message) => message.messageId === origine.messageId)
  if (coupe < 0 || branche.messages.length <= coupe) return aucun
  const paires = new Map<string, string>()
  for (let rang = 0; rang <= coupe; rang += 1) {
    const dansLaSource = source.messages[rang]
    const dansLaBranche = branche.messages[rang]
    if (
      !dansLaSource ||
      !dansLaBranche ||
      dansLaSource.role !== dansLaBranche.role ||
      dansLaSource.ts !== dansLaBranche.ts ||
      (dansLaSource.role === 'user' &&
        (dansLaSource.content ?? '') !== (dansLaBranche.content ?? ''))
    )
      return aucun
    if (dansLaSource.messageId && dansLaBranche.messageId)
      paires.set(dansLaBranche.messageId, dansLaSource.messageId)
  }
  return paires
}

const horodatage = (ms: number): string =>
  `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`

const uneLigne = (texte: string): string => texte.replace(/\s+/gu, ' ').trim()

const ligneDeResultat = (quand: number, etat: StatutDemande, constat: string): string =>
  `\nRésultat (${horodatage(quand)}) : ${LIBELLES_STATUT[etat]} — ${uneLigne(constat)}\n`

export function ficheNeuve(entree: {
  conversationId: string
  messageId: string
  demandeur?: string
  dossier?: string
  classement: ClassementDeLaFiche
  texte: string
  etat: StatutDemande
  constat: string
  motifArret?: MotifArretDuTour
  quand: number
}): string {
  const iso = new Date(entree.quand).toISOString()
  return `${[
    `status: ${entree.etat}`,
    ...(entree.motifArret ? [`motif-arret: ${entree.motifArret}`] : []),
    `session: ${entree.conversationId}`,
    'regime: leger',
    `demande: ${entree.messageId}`,
    ...(entree.demandeur ? [`demandeur: ${uneLigne(entree.demandeur)}`] : []),
    ...(entree.dossier ? [`dossier: ${uneLigne(entree.dossier)}`] : []),
    `classement: ${entree.classement}`,
    `cree: ${iso}`,
    `maj: ${iso}`,
    '',
    '## Besoin',
    entree.texte
  ].join('\n')}\n${ligneDeResultat(entree.quand, entree.etat, entree.constat)}`
}

/** Réécrit l'état (et le motif d'arrêt) dans l'en-tête seul : le texte de l'utilisateur commence après la première ligne vide. */
export function ficheMiseAJour(
  texte: string,
  etat: StatutDemande,
  quand: number,
  motifArret?: MotifArretDuTour
): string {
  const fin = texte.indexOf('\n\n')
  if (fin < 0) return texte
  let entete = texte
    .slice(0, fin)
    .replace(/^status: .*$/mu, `status: ${etat}`)
    .replace(/^maj: .*$/mu, `maj: ${new Date(quand).toISOString()}`)
  if (motifArret) {
    entete = /^motif-arret: .*$/mu.test(entete)
      ? entete.replace(/^motif-arret: .*$/mu, `motif-arret: ${motifArret}`)
      : entete.replace(/^status: .*$/mu, (ligne) => `${ligne}\nmotif-arret: ${motifArret}`)
  } else {
    entete = entete.replace(/\nmotif-arret: .*$/mu, '').replace(/^motif-arret: .*\n/mu, '')
  }
  return `${entete}${texte.slice(fin)}`
}

/**
 * L'état et le titre d'une fiche, lus sur son RUN.md : l'état de l'EN-TÊTE seul — un
 * texte d'utilisateur qui écrit « status: » plus bas ne compte pas —, le titre = la première ligne
 * non vide sous `## Besoin`.
 */
export function resumeDeLaFiche(texte: string): {
  statut?: StatutDemande
  motifArret?: MotifArretDuTour
  titre: string
} {
  const fin = texte.indexOf('\n\n')
  const entete = fin < 0 ? texte : texte.slice(0, fin)
  const lu = /^status: (.+)$/mu.exec(entete)?.[1]?.trim()
  const statut = STATUTS_DEMANDE.find((s) => s === lu)
  const luMotif = /^motif-arret: (.+)$/mu.exec(entete)?.[1]?.trim()
  const motifArret = MOTIFS_ARRET_DU_TOUR.find((m) => m === luMotif)
  const titreDuBesoin = '\n## Besoin\n'
  const debut = texte.indexOf(titreDuBesoin)
  const besoin = debut < 0 ? '' : texte.slice(debut + titreDuBesoin.length)
  const titre = uneLigne(besoin.split('\n').find((ligne) => ligne.trim()) ?? '').slice(0, 120)
  return { ...(statut ? { statut } : {}), ...(motifArret ? { motifArret } : {}), titre }
}

/** Une demande dont la fiche dit autre chose que le Board : ce qu'il faut faire suivre à la fiche. */
export interface EcartAResynchroniser {
  conversationId: string
  messageId: string
  etatDuBoard: StatutDemande
  constatDuBoard: string
  motifArretDuBoard?: MotifArretDuTour
}

export type ResynchroniserLesFiches = (
  ecarts: readonly EcartAResynchroniser[],
  manquantes?: readonly DemandeDeLaCarte[]
) => Promise<number>

export function creerFichesDeDemande(deps: {
  racine: string
  maintenant?: () => number
  /** Lit, au moment d'écrire la fiche, si le travail d'un tour est arrivé : même décision que le Board. */
  arrivee?: () => ArriveeDuTour
}): {
  /** Range le tour qui vient de finir ; `null` = rien à ranger (question, tour sans demande). */
  noterTour: (tour: TourPourLaFiche) => Promise<LigneDeFiche | null>
  /**
   * Fait pointer les demandes recopiées dans une branche sur la fiche de leur original. Rend le
   * nombre de lignes ajoutées ; rejouée, elle n'ajoute rien.
   */
  rattacherLaBranche: (entree: {
    branche: BranchePourLaFiche
    source: ConversationPourLaCarte
  }) => Promise<number>
  /** Une ligne par demande rangée, pour la mesure. */
  lignes: () => Promise<LigneDeFiche[]>
  /**
   * Les fiches qu'un fil a nourries, la plus récente d'abord : les siennes, et celle d'un autre fil
   * quand il y a rangé une suite (un lot de chantier). Le panneau RUN.md du fil les liste.
   */
  fichesDuFil: (conversationId: string) => Promise<FicheDeDemande[]>
  /** La fiche de chaque demande rangée : le lien des post-it du Board. */
  fichesDesDemandes: () => Promise<FichesDesDemandes>
  /**
   * La même chose pour le calcul du Board, sous la clé du journal (`cleDuJournal`) et
   * relative à `demandes/` : c'est elle qui fait le post-it. Aucun RUN.md n'est ouvert.
   */
  fichesParDemande: () => Promise<Map<string, string>>
  /**
   * Fait suivre à la fiche l'état que le Board montre APRÈS coup : une fiche n'est écrite qu'à la fin
   * du tour, or une fusion peut arriver plus tard, ou une règle de lecture changer. Chaque écart rend
   * une ligne « Résultat » et réécrit l'en-tête. Rend le nombre de fiches corrigées ; rejouée sans
   * changement, elle n'ajoute rien.
   */
  resynchroniser: ResynchroniserLesFiches
  /** Un fil supprimé emporte ses fiches, comme ses autres fichiers. */
  retirerLeFil: (conversationId: string) => Promise<void>
} {
  const dossier = join(deps.racine, DOSSIER_DES_FICHES)
  const cheminIndex = join(dossier, INDEX_DES_FICHES)
  const maintenant = deps.maintenant ?? Date.now
  let memoire: IndexDesFiches | null = null
  let separateur = ''
  let file: Promise<unknown> = Promise.resolve()

  function enFile<T>(travail: () => Promise<T>): Promise<T> {
    const tour = file.then(travail)
    file = tour.catch(() => undefined)
    return tour
  }

  async function chargerIndex(): Promise<IndexDesFiches> {
    if (memoire) return memoire
    let texte = ''
    try {
      texte = await readFile(cheminIndex, 'utf8')
    } catch (erreur) {
      // Absent avant la toute première fiche. Toute autre panne remonte : repartir d'un index vide
      // ferait croire que chaque suite n'a pas de fiche.
      if ((erreur as NodeJS.ErrnoException).code !== 'ENOENT') throw erreur
    }
    // Une ligne coupée ne doit pas engloutir la première ligne du rattrapage à la relecture.
    separateur = texte && !texte.endsWith('\n') ? '\n' : ''
    memoire = lireIndexDesFiches(texte)
    return memoire
  }

  async function enregistrer(
    index: IndexDesFiches,
    ligne: LigneDeFiche | RetraitDuFil
  ): Promise<void> {
    await mkdir(dossier, { recursive: true })
    await appendFile(cheminIndex, `${separateur}${JSON.stringify(ligne)}\n`, 'utf8')
    separateur = ''
    appliquer(index, ligne)
  }

  // Entre les deux renommages de l'écriture avec « ecarter », seul le .bak existe.
  // Restaurer le chemin de l'index sans jamais remplacer une version réapparue entre-temps.
  async function etatFiche(chemin: string): Promise<Stats | undefined> {
    try {
      return await stat(chemin)
    } catch (erreur) {
      if ((erreur as NodeJS.ErrnoException).code !== 'ENOENT') throw erreur
    }
    try {
      await copyFile(`${chemin}.bak`, chemin, constants.COPYFILE_EXCL)
    } catch (erreur) {
      const code = (erreur as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return undefined
      if (code !== 'EEXIST') throw erreur
    }
    return stat(chemin)
  }

  /** Ajoute à une fiche existante ; `false` = son RUN.md a disparu du disque. */
  async function ajouter(
    fiche: string,
    ajout: string,
    etat: StatutDemande,
    quand: number,
    motifArret?: MotifArretDuTour
  ): Promise<boolean> {
    const chemin = join(dossier, fiche)
    if (!(await etatFiche(chemin))) return false
    const texte = depotEnCours(chemin) ?? (await readFile(chemin, 'utf8'))
    // fix-ok: ouvrir le RUN.md en écriture échouait sur un verrou Windows (EBUSY) avant même
    // l'indexation. Remplacer directement un fichier existant a aussi pris 20 s sur ce poste.
    deposerFichier(chemin, `${ficheMiseAJour(texte, etat, quand, motifArret)}${ajout}`, {
      ecarter: true
    })
    if (!(await attendreFichier(chemin))) throw new Error(`Fiche non enregistrée : ${fiche}`)
    return true
  }

  async function creerFiche(entree: Parameters<typeof ficheNeuve>[0]): Promise<string> {
    const nom = `${entree.conversationId}/${slugify(entree.texte)}-${entree.quand.toString(36)}`
    const contenu = ficheNeuve(entree)
    // Un rattrapage peut créer plusieurs fiches de même titre au même instant.
    for (let numero = 1; ; numero++) {
      const fiche = `${nom}${numero === 1 ? '' : `-${numero}`}/RUN.md`
      const chemin = join(dossier, fiche)
      await mkdir(dirname(chemin), { recursive: true })
      try {
        await writeFile(chemin, contenu, { encoding: 'utf8', flag: 'wx' })
        return fiche
      } catch (erreur) {
        if ((erreur as NodeJS.ErrnoException).code !== 'EEXIST') throw erreur
      }
    }
  }

  /** Une coupure entre la création et l'indexation peut laisser une fiche sans ligne. Seul
   * son en-tête fait foi : le texte d'une demande peut lui-même citer une autre fiche. */
  async function fichesNonIndexees(
    fil: string,
    connues: Set<string>
  ): Promise<Map<string, string>> {
    const trouvees = new Map<string, string>()
    const dossiers = await readdir(join(dossier, fil), { withFileTypes: true }).catch(
      (erreur: NodeJS.ErrnoException) => {
        if (erreur.code === 'ENOENT') return []
        throw erreur
      }
    )
    for (const entree of dossiers) {
      if (!entree.isDirectory()) continue
      const fiche = `${fil}/${entree.name}/RUN.md`
      if (connues.has(fiche)) continue
      // Inventaire en lecture seule : un autre dossier peut appartenir à une demande hors période.
      const texte = await readFile(join(dossier, fiche), 'utf8').catch(
        (erreur: NodeJS.ErrnoException) => {
          if (erreur.code === 'ENOENT') return undefined
          throw erreur
        }
      )
      if (!texte) continue
      const entete = texte.split(/\r?\n\r?\n/u, 1)[0].split(/\r?\n/u)
      const message = entete
        .find((ligne) => ligne.startsWith('demande: '))
        ?.slice('demande: '.length)
      if (message && entete.includes(`session: ${fil}`) && entete.includes('regime: leger'))
        trouvees.set(message, fiche)
    }
    return trouvees
  }

  async function rattraper(
    index: IndexDesFiches,
    demandes: readonly DemandeDeLaCarte[]
  ): Promise<number> {
    if (!demandes.length) return 0
    const depuis = debutDesFiches(index.parMessage.values())
    if (depuis === null) return 0
    const aRanger = demandes
      .filter(
        (d): d is DemandeDeLaCarte & { messageId: string; debut: number } =>
          !!d.messageId &&
          FIL_LISIBLE.test(d.conversationId) &&
          d.debut !== undefined &&
          Number.isFinite(d.debut) &&
          d.debut >= depuis &&
          d.statut !== 'en-cours' &&
          d.besoin?.nature !== 'aucun'
      )
      .sort((a, b) => a.debut - b.debut || a.rang - b.rang)
    // Le Board présente les demandes récentes d'abord. Rejouer le passé dans l'ordre pour
    // qu'une suite retrouve la fiche qui était courante à sa date, y compris dans un autre fil.
    const passe = lireIndexDesFiches('')
    const lignes = [...index.parMessage.values()].sort(
      (a, b) => dateDeLaDemande(a) - dateDeLaDemande(b)
    )
    const connues = new Set(lignes.filter((l) => l.role === 'besoin').map((l) => l.fiche))
    const orphelines = new Map<string, Map<string, string>>()
    let position = 0
    let ajoutees = 0
    for (const demande of aRanger) {
      const { conversationId, messageId, debut, besoin } = demande
      if (index.parMessage.has(cleDuJournal(conversationId, messageId))) continue
      while (position < lignes.length && dateDeLaDemande(lignes[position]) <= debut)
        appliquer(passe, lignes[position++])
      const place = placerLaDemande(besoin ?? null, conversationId, passe)
      const commun = {
        v: 1 as const,
        ts: maintenant(),
        conversationId,
        messageId,
        demandeLe: debut,
        etat: demande.statut,
        constat: demande.constat,
        ...(demande.motifArret ? { motifArret: demande.motifArret } : {})
      }
      if (!orphelines.has(conversationId))
        orphelines.set(conversationId, await fichesNonIndexees(conversationId, connues))
      let fiche = orphelines.get(conversationId)?.get(messageId)
      let role: LigneDeFiche['role'] = 'besoin'
      // Une suite peut déjà figurer dans le texte sans avoir atteint l'index. Rattacher
      // seulement la ligne préserve le texte et l'état de la dernière suite du RUN.md.
      if (!fiche && place.fiche && (await etatFiche(join(dossier, place.fiche)))?.isFile()) {
        fiche = place.fiche
        role = 'suite'
      }
      const classement = !fiche && place.fiche ? 'deduit' : place.classement
      fiche ??= await creerFiche({
        ...commun,
        classement,
        texte: demande.texte ?? demande.titre,
        quand: commun.ts,
        ...(demande.demandeur?.nom ? { demandeur: demande.demandeur.nom } : {})
      })
      const ligne = { ...commun, fiche, role, classement }
      await enregistrer(index, ligne)
      appliquer(passe, ligne)
      ajoutees++
    }
    return ajoutees
  }

  return {
    // fix-ok: cause mesurée — la fiche est écrite à la fin du tour et jamais revue ; elle gardait l'état d'alors
    // alors que la carte (demandesDuFil) lit désormais l'arrivée sur main. Mesuré par le rejeu sur données
    // réelles : 10 écarts fiche/Board sur 10 avant correctif.
    async noterTour({ evenement, conversation }) {
      const { conversationId, messageId } = evenement
      if (!FIL_LISIBLE.test(conversationId) || evenement.besoin?.nature === 'aucun') return null
      // Hors de la file : l'état dit ce que le fil montre à la fin de CE tour.
      const demande = conversation
        ? demandesDuFil(conversation, deps.arrivee?.()).find((d) => d.messageId === messageId)
        : undefined
      // Ni compactage ni consigne interne : ce que le Board ne montre pas n'a pas de fiche.
      if (!demande) return null
      return enFile(async () => {
        const index = await chargerIndex()
        const deja = index.parMessage.get(cleDuJournal(conversationId, messageId))
        const quand = maintenant()
        const demandeLe = evenement.demandeLe ?? demande.debut
        const commun = {
          v: 1 as const,
          ts: quand,
          conversationId,
          messageId,
          ...(demandeLe === undefined ? {} : { demandeLe }),
          etat: demande.statut,
          constat: demande.constat,
          ...(demande.motifArret ? { motifArret: demande.motifArret } : {})
        }
        const resultat = ligneDeResultat(quand, demande.statut, demande.constat)

        // Reprise ou continuation du MÊME message : on met l'état à jour, sans refaire de bloc.
        if (deja) {
          if (
            deja.etat === demande.statut &&
            deja.constat === demande.constat &&
            deja.motifArret === demande.motifArret
          )
            return deja
          await ajouter(deja.fiche, resultat, demande.statut, quand, demande.motifArret)
          const { motifArret: _ancienMotif, ...sansAncienMotif } = deja
          const ligne: LigneDeFiche = { ...sansAncienMotif, ...commun }
          await enregistrer(index, ligne)
          return ligne
        }

        const texte = demande.texte ?? demande.titre
        const place = placerLaDemande(evenement.besoin, conversationId, index)
        if (place.fiche) {
          const bloc = `\n## Suite (${horodatage(quand)}, ${conversationId})\n${texte}\n${resultat}`
          if (await ajouter(place.fiche, bloc, demande.statut, quand, demande.motifArret)) {
            const ligne: LigneDeFiche = {
              ...commun,
              fiche: place.fiche,
              role: 'suite',
              classement: place.classement
            }
            await enregistrer(index, ligne)
            return ligne
          }
        }

        // Une fiche disparue du disque : sa suite repart sur une neuve, marquée déduite.
        const classement = place.fiche ? 'deduit' : place.classement
        const fiche = await creerFiche({
          ...commun,
          ...(evenement.demandeur?.nom ? { demandeur: evenement.demandeur.nom } : {}),
          ...(evenement.demandeur?.dossier ? { dossier: evenement.demandeur.dossier } : {}),
          classement,
          texte,
          quand
        })
        const ligne: LigneDeFiche = { ...commun, fiche, role: 'besoin', classement }
        await enregistrer(index, ligne)
        return ligne
      })
    },
    async rattacherLaBranche({ branche, source }) {
      if (!FIL_LISIBLE.test(branche.id)) return 0
      const paires = messagesRecopies(branche, source)
      if (paires.size === 0) return 0
      return enFile(async () => {
        const index = await chargerIndex()
        // Le calcul du Board seulement s'il y a quelque chose à pointer : au démarrage, toutes les
        // branches passent ici, et presque toutes viennent de fils sans fiche.
        const aPointer = [...paires].some(
          ([dansLaBranche, dansLaSource]) =>
            index.parMessage.has(cleDuJournal(source.id, dansLaSource)) &&
            !index.parMessage.has(cleDuJournal(branche.id, dansLaBranche))
        )
        if (!aPointer) return 0
        const recopiees = demandesDuFil(branche, deps.arrivee?.()).filter(
          (demande) => demande.messageId !== undefined && paires.has(demande.messageId)
        )
        let ajoutees = 0
        for (const demande of recopiees) {
          const messageId = demande.messageId as string
          if (index.parMessage.has(cleDuJournal(branche.id, messageId))) continue
          const original = index.parMessage.get(
            cleDuJournal(source.id, paires.get(messageId) as string)
          )
          // L'original n'a pas de fiche (plus ancien que ce module, ou une question) : rien à pointer.
          if (!original) continue
          const demandeLe = demande.debut ?? original.demandeLe
          await enregistrer(index, {
            v: 1,
            ts: maintenant(),
            fiche: original.fiche,
            conversationId: branche.id,
            messageId,
            ...(demandeLe === undefined ? {} : { demandeLe }),
            role: 'copie',
            classement: original.classement,
            etat: demande.statut,
            constat: demande.constat,
            ...(demande.motifArret ? { motifArret: demande.motifArret } : {})
          })
          ajoutees += 1
        }
        return ajoutees
      })
    },
    lignes: () => enFile(async () => [...(await chargerIndex()).parMessage.values()]),
    fichesDuFil(conversationId) {
      return enFile(async () => {
        if (!FIL_LISIBLE.test(conversationId)) return []
        const parFiche = new Map<string, LigneDeFiche[]>()
        for (const ligne of (await chargerIndex()).parMessage.values()) {
          const deja = parFiche.get(ligne.fiche)
          if (deja) deja.push(ligne)
          else parFiche.set(ligne.fiche, [ligne])
        }
        const fiches: FicheDeDemande[] = []
        for (const [fiche, lignes] of parFiche) {
          if (!lignes.some((ligne) => ligne.conversationId === conversationId)) continue
          const chemin = join(dossier, fiche)
          const etat = await etatFiche(chemin)
          if (!etat) continue
          const maj = etat.mtimeMs
          const texte = await readFile(chemin, 'utf8')
          const resume = resumeDeLaFiche(texte)
          const derniere = lignes.reduce((a, b) => (b.ts > a.ts ? b : a))
          fiches.push({
            chemin,
            conversationId: fiche.split('/')[0] ?? conversationId,
            titre: resume.titre,
            statut: resume.statut ?? derniere.etat,
            maj,
            // Une copie dans une branche n'est pas une demande de plus : c'est la même, ailleurs.
            demandes: lignes.filter((ligne) => ligne.role !== 'copie').length
          })
        }
        return fiches.sort((a, b) => b.maj - a.maj)
      })
    },
    fichesDesDemandes() {
      return enFile(async () => {
        const carte: FichesDesDemandes = {}
        for (const ligne of (await chargerIndex()).parMessage.values()) {
          const duFil = (carte[ligne.conversationId] ??= {})
          duFil[ligne.messageId] = join(dossier, ligne.fiche)
        }
        return carte
      })
    },
    fichesParDemande() {
      return enFile(async () => {
        const parDemande = new Map<string, string>()
        for (const [cle, ligne] of (await chargerIndex()).parMessage)
          parDemande.set(cle, ligne.fiche)
        return parDemande
      })
    },
    resynchroniser(ecarts, manquantes = []) {
      if (!ecarts.length && !manquantes.length) return Promise.resolve(0)
      return enFile(async () => {
        const index = await chargerIndex()
        let corrigees = await rattraper(index, manquantes)
        for (const ecart of ecarts) {
          const ligne = index.parMessage.get(cleDuJournal(ecart.conversationId, ecart.messageId))
          if (!ligne || ligne.etat === ecart.etatDuBoard) continue
          const quand = maintenant()
          const suivie = await ajouter(
            ligne.fiche,
            ligneDeResultat(quand, ecart.etatDuBoard, ecart.constatDuBoard),
            ecart.etatDuBoard,
            quand,
            ecart.motifArretDuBoard
          )
          // Fiche disparue du disque : rien à suivre, elle ne compte plus dans la comparaison.
          if (!suivie) continue
          const { motifArret: _ancienMotif, ...sansAncienMotif } = ligne
          await enregistrer(index, {
            ...sansAncienMotif,
            ts: quand,
            etat: ecart.etatDuBoard,
            constat: ecart.constatDuBoard,
            ...(ecart.motifArretDuBoard ? { motifArret: ecart.motifArretDuBoard } : {})
          })
          corrigees += 1
        }
        return corrigees
      })
    },
    retirerLeFil(conversationId) {
      return enFile(async () => {
        if (!FIL_LISIBLE.test(conversationId)) return
        const index = await chargerIndex()
        /*
         * Une fiche que d'autres fils ont nourrie porte AUSSI leur histoire : elle reste (
         * 21 demandes perdues avec). Seul ce que
         * le fil retiré était le seul à nourrir part avec lui.
         */
        const gardees = [
          ...new Set(
            [...index.parMessage.values()]
              .filter(
                (l) =>
                  l.conversationId !== conversationId && l.fiche.startsWith(`${conversationId}/`)
              )
              .map((l) => l.fiche)
          )
        ]
        const racineDuFil = join(dossier, conversationId)
        if (gardees.length === 0) supprimerArbre(racineDuFil)
        else {
          const dossiersGardes = new Set(gardees.map((fiche) => fiche.split('/')[1]))
          let entrees: string[] = []
          try {
            entrees = await readdir(racineDuFil)
          } catch (erreur) {
            if ((erreur as NodeJS.ErrnoException).code !== 'ENOENT') throw erreur
          }
          for (const entree of entrees)
            if (!dossiersGardes.has(entree)) supprimerArbre(join(racineDuFil, entree))
        }
        await enregistrer(index, {
          v: 1,
          ts: maintenant(),
          retraitDuFil: conversationId,
          ...(gardees.length ? { fichesGardees: gardees } : {})
        })
      })
    }
  }
}
