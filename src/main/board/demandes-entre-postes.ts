/**
 * LES DEMANDES ENTRE POSTES (plan « Vue Équipe », lot 3).
 *
 * Demande : écrire dans l'Autowin d'un collègue par le dossier partagé du Board. Chaque poste
 * n'écrit QUE dans son sous-dossier `<dossier du Board>\<son compte>\` :
 *  - une demande envoyée y va dans `envois\<compte destinataire>\<id>.json` ;
 *  - la réponse à une demande reçue y va dans `reponses\<compte expéditeur>\<id>.json`.
 * Il relit ceux des autres : leurs `envois\<mon compte>\` pour les demandes qui me sont adressées,
 * leurs `reponses\<mon compte>\` pour le sort des miennes.
 *
 * Par défaut, une demande reçue part sans rien demander (« tout accepter », `toutAccepter`). Un poste
 * qui décoche ce réglage ne la lance qu'avec son accord : `accepter`, ou son expéditeur dans la liste
 * locale « autoriser sans demander ». Ces deux réglages sont rangés dans le dossier de données du
 * poste, jamais lus sur le partage : un fichier posé là par un autre poste n'accorde rien.
 * Le sous-dossier où elle est lue dit seul d'où elle vient : une demande qui se dit
 * d'un autre compte est écartée. Acceptée, elle lance un vrai tour (`lancer`) dans le fil visé ou
 * dans un fil neuf du projet demandé, une fois : le journal local `demandes-recues.jsonl` la note
 * AVANT le lancement, et un id noté n'est plus jamais présenté, même rejoué après un redémarrage.
 *
 * Rien de cela ne grossit sans fin : au plus une fois par heure, la relève retire MES envois devenus
 * inutiles (périmés, ou répondus et lus) et les lignes du journal trop vieilles pour servir.
 *
 * Un partage réseau peut être lent ou injoignable : rien ici ne lève, l'échec est rendu à la vue.
 */
import { randomUUID } from 'node:crypto'
import { appendFile, lstat, mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DOSSIER_DES_ENVOIS,
  DOSSIER_DES_REPONSES,
  FORMAT_DES_DEMANDES,
  FORMAT_DES_REPONSES,
  TAILLE_MAX_D_UNE_DEMANDE,
  compteLisible,
  demandeLisible,
  identifiantLisible,
  reponseLisible,
  type CibleDeLaDemande,
  type DemandeEntrePostes,
  type ReponseEntrePostes
} from '../../shared/fils-partages'
import { objetOuNull } from '../../shared/is-record'
import { estUnDossier } from '../fichiers/dossiers'
import { nomDuCollegue } from './board-collegues'
import { ecrireEntier } from './board-dossier'
import { COLLEGUES_MAX } from './fils-partages'

export const DELAI_DE_RELEVE_MS = 10_000
/** Une demande plus longue n'est pas envoyée : elle est refusée, jamais coupée. */
export const TEXTE_D_ENVOI_MAX = 8_000
export const ENVOIS_PAR_HEURE_MAX = 20
/** Au-delà, une demande n'est plus présentée : son expéditeur l'a sans doute oubliée. */
export const JOURS_DE_VALIDITE = 7
/** Demandes nouvelles lues par expéditeur à chaque relève : les suivantes attendent la prochaine. */
export const DEMANDES_LUES_PAR_RELEVE_MAX = 50
export const ENVOIS_SUIVIS_MAX = 200
export const COMPTES_AUTORISES_MAX = 50
/**
 * Au-delà, une ligne du journal ne sert plus : sa demande, datée d'une heure d'avance au plus quand
 * elle a été notée, est périmée.
 */
export const JOURS_DE_MEMOIRE_DU_JOURNAL = JOURS_DE_VALIDITE + 1
export const FICHIER_DES_DEMANDES_RECUES = 'demandes-recues.jsonl'
/** Les deux réglages locaux de l'accord : `{ comptes, toutAccepter }`. */
export const FICHIER_DES_COMPTES_AUTORISES = 'demandes-autorisees.json'
/** Une réponse ne porte qu'un id, un statut, un fil et une date. */
const TAILLE_MAX_D_UNE_REPONSE = 4 * 1024
/** Une date plus avancée que l'horloge de ce poste d'une heure : elle ne pourrait jamais expirer. */
const AVANCE_MAX_MS = 3_600_000
const HEURE_MS = 3_600_000
const JOUR_MS = 86_400_000

// ———————————————————————————————————————————————————————————————— ce que la vue reçoit

/** Une demande reçue qui attend : l'accord de ce poste, ou un nouvel essai après un départ refusé. */
export interface DemandeRecue {
  /** Le sous-dossier où elle a été lue : seul il dit d'où elle vient. */
  compte: string
  /** Le nom que l'expéditeur s'est choisi, sinon son compte. */
  nom: string
  id: string
  texte: string
  cible: CibleDeLaDemande
  /** ISO 8601, écrit par l'expéditeur. */
  creeA: string
  /** Quand ce poste l'a lue (ms). */
  recueA: number
  /** Le dernier essai de lancement refusé (fil occupé, projet absent) : elle reste en attente. */
  erreur?: string
}

export interface EtatDesDemandesRecues {
  /** La plus ancienne d'abord. */
  demandes: DemandeRecue[]
  /** Les demandes de tous les collègues partent sans demander : vrai par défaut (réglage local). */
  toutAccepter: boolean
  /** Les comptes dont les demandes partent sans demander quand `toutAccepter` est décoché. */
  autorises: string[]
  /** La dernière relève a échoué (partage injoignable) ; effacée par la suivante réussie. */
  erreur?: string
}

/** Une demande envoyée par ce poste, et ce que son destinataire en a fait. */
export interface EnvoiSuivi {
  id: string
  /** Le compte du destinataire. */
  a: string
  texte: string
  cible: CibleDeLaDemande
  creeA: string
  statut: 'envoyee' | 'acceptee' | 'refusee'
  /** Le fil où la demande acceptée est partie, chez le destinataire. */
  conversationId?: string
  /** ISO 8601 : quand il a répondu. */
  reponduA?: string
}

export type ResultatDeDemande<T extends object = object> =
  ({ ok: true } & T) | { ok: false; erreur: string }

// ———————————————————————————————————————————————————————————————— un fil neuf dans un projet

/** Ce qu'il faut d'un fil pour retrouver son projet et en ouvrir un voisin. */
export interface FilDuMagasin {
  id: string
  provider?: string
  projectPath?: string
}

export interface MagasinOuOuvrirUnFil<R extends FilDuMagasin> {
  /** Du plus récemment touché au moins récent. */
  listResumes: () => readonly R[]
  create: (p: { title: string; provider: string; projectPath?: string }) => { id: string }
  /** Un libellé y devient la catégorie du fil (`rangerDansDossier` du magasin). */
  rangerDansDossier: (id: string, projectPath: string | null) => unknown
}

/**
 * Ouvre un fil neuf dans le projet de cette clé, celle du Board (`groupeDe`) : il prend le dossier
 * de travail, ou la catégorie, et le modèle IA du fil le plus récent du projet. Un projet où aucun
 * fil n'est rangé sur ce poste n'existe pas ici : refus lisible, rien n'est créé.
 */
export function ouvrirUnFilDuProjet<R extends FilDuMagasin>(
  magasin: MagasinOuOuvrirUnFil<R>,
  groupe: (fil: R) => { key: string; kind: string },
  projet: string,
  titre: string
): ResultatDeDemande<{ conversationId: string }> {
  const voulu = projet.trim()
  let trouve: { fil: R; key: string; kind: string } | undefined
  for (const fil of magasin.listResumes()) {
    const g = groupe(fil)
    // Une analyse automatique n'est pas un projet où l'on travaille.
    if (g.kind !== 'dossier' && g.kind !== 'categorie' && g.kind !== 'divers') continue
    // Un dossier Windows ne distingue pas la casse ; une catégorie est un libellé, gardé tel quel.
    const pareil =
      g.key === voulu || (g.kind === 'dossier' && g.key.toLowerCase() === voulu.toLowerCase())
    if (pareil) {
      trouve = { fil, ...g }
      break
    }
  }
  if (!trouve) return { ok: false, erreur: `Le projet « ${voulu} » n'existe pas sur ce poste.` }
  const { fil, key, kind } = trouve
  const dossier = kind === 'dossier' ? key : fil.projectPath
  const cree = magasin.create({
    title: titre,
    provider: fil.provider || 'claude',
    ...(dossier ? { projectPath: dossier } : {})
  })
  if (kind === 'categorie') magasin.rangerDansDossier(cree.id, key)
  return { ok: true, conversationId: cree.id }
}

// ———————————————————————————————————————————————————————————————— le module

export interface DemandesEntrePostes {
  /** Relève tout de suite, puis toutes les `delaiMs`. À appeler quand tous les fils sont chargés. */
  demarrer: () => void
  arreter: () => void
  /** Une relève maintenant ; rend quand elle est finie (celle en cours, s'il y en a une). */
  relever: () => Promise<void>
  envoyer: (
    a: unknown,
    texte: unknown,
    cible: unknown
  ) => Promise<ResultatDeDemande<{ id: string }>>
  recues: () => Promise<EtatDesDemandesRecues>
  accepter: (compte: unknown, id: unknown) => Promise<ResultatDeDemande<{ conversationId: string }>>
  refuser: (compte: unknown, id: unknown) => Promise<ResultatDeDemande>
  mesEnvois: () => Promise<{ envois: EnvoiSuivi[]; erreur?: string }>
  autoriserSansDemander: (
    compte: unknown,
    actif: unknown
  ) => Promise<ResultatDeDemande<{ autorises: string[] }>>
  accepterToutSansDemander: (
    actif: unknown
  ) => Promise<ResultatDeDemande<{ toutAccepter: boolean }>>
}

export interface DependancesDesDemandes {
  /** Le dossier du Board et le sous-dossier de CE poste ; `null` = aucun dossier choisi. */
  ou: () => { dossier: string; poste: string } | null
  /** Le nom choisi par ce poste, écrit dans ses demandes. */
  nom: () => string
  /** Le dossier de données du poste : le journal des demandes reçues et la liste des autorisés. */
  donnees: string
  filExiste: (conversationId: string) => boolean
  /** Ouvre un fil neuf dans le projet de cette clé (celle du Board), ou dit pourquoi il ne le peut pas. */
  ouvrirFil: (projet: string, titre: string) => ResultatDeDemande<{ conversationId: string }>
  /** Lance un vrai tour dans le fil (`lancerDansConversation`) ; rend la main à son démarrage. */
  lancer: (conversationId: string, prompt: string) => Promise<{ ok: boolean; error?: string }>
  /** Les demandes en attente ont changé (arrivée, acceptation, refus) : la vue se redessine. */
  signaler?: (etat: EtatDesDemandesRecues) => void
  maintenant?: () => number
  delaiMs?: number
  planifier?: (fn: () => void, ms: number) => { annuler: () => void }
  idAleatoire?: () => string
}

/** Une ligne du journal local : la décision prise sur une demande, et le fil où elle est partie. */
interface LigneDuJournal {
  compte: string
  id: string
  /** `annulee` : le lancement a échoué après la note, la demande redevient en attente. */
  statut: 'acceptee' | 'refusee' | 'annulee'
  conversationId?: string
  a: string
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const estAbsent = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
/** Une demande est la même d'où qu'on la regarde : son expéditeur et son id. */
const cle = (compte: string, id: string): string => `${compte.toLowerCase()}/${id}`

/** L'id d'un fichier `<id>.json`, ou `null` : rien d'autre ne se lit, ni provisoire ni nom piégé. */
function idDuFichier(nom: string): string | null {
  return nom.endsWith('.json') ? identifiantLisible(nom.slice(0, -'.json'.length)) : null
}

/** Le texte qui part dans le fil : qui le demande, puis sa demande telle qu'il l'a écrite. */
export function texteDuTour(demande: Pick<DemandeRecue, 'nom' | 'texte'>): string {
  return `Demande de ${demande.nom} depuis son Autowin : ${demande.texte}`
}

function titreDuFilNeuf(demande: DemandeRecue): string {
  const debut = demande.texte.replace(/\s+/g, ' ').trim()
  return `Demande de ${demande.nom} : ${debut.length > 60 ? `${debut.slice(0, 59)}…` : debut}`
}

/** Une ligne du journal relue, ou `null` : le journal est local, mais un fichier se corrompt. */
function ligneLue(texte: string): LigneDuJournal | null {
  let o: Record<string, unknown> | null
  try {
    o = objetOuNull(JSON.parse(texte))
  } catch {
    return null
  }
  const compte = o && compteLisible(o.compte)
  const id = o && identifiantLisible(o.id)
  const statut = o?.statut
  if (!compte || !id) return null
  if (statut !== 'acceptee' && statut !== 'refusee' && statut !== 'annulee') return null
  return { compte, id, statut, a: typeof o?.a === 'string' ? o.a : '' }
}

export function creerDemandesEntrePostes(deps: DependancesDesDemandes): DemandesEntrePostes {
  const maintenant = deps.maintenant ?? Date.now
  const delaiMs = deps.delaiMs ?? DELAI_DE_RELEVE_MS
  const idAleatoire = deps.idAleatoire ?? randomUUID
  const planifier =
    deps.planifier ??
    ((fn: () => void, ms: number): { annuler: () => void } => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return { annuler: () => clearTimeout(t) }
    })
  const journal = join(deps.donnees, FICHIER_DES_DEMANDES_RECUES)
  const fichierDesAutorises = join(deps.donnees, FICHIER_DES_COMPTES_AUTORISES)

  const enAttente = new Map<string, DemandeRecue>()
  /** Acceptées ou refusées : jamais plus présentées. */
  const traitees = new Set<string>()
  /** En train de partir (`accepter` en vol) : ni relue, ni acceptée une seconde fois. */
  const enCours = new Set<string>()
  /** Le fil neuf déjà ouvert pour une demande dont le lancement a échoué : repris au nouvel essai. */
  const filsOuverts = new Map<string, string>()
  /** Les réponses que le partage n'a pas prises (injoignable) : réécrites à chaque relève. */
  const reponsesARecrire = new Map<string, { compte: string; reponse: ReponseEntrePostes }>()
  /** Les fichiers écartés, par date et taille : un fichier piégé inchangé n'est pas relu. */
  const ecartes = new Map<string, string>()
  /** Mes envois et les réponses à eux, par date et taille : un fichier inchangé n'est pas relu. */
  const lusDuPartage = new Map<string, { empreinte: string; valeur: unknown }>()
  let autorises: string[] = []
  let toutAccepter = true
  /** Les dates de mes envois de la dernière heure ; relues une fois sur le partage. */
  let envoisRecents: number[] | null = null
  let erreurDeReleve: string | undefined
  /** À part : une relève qui réussit n’efface pas l’échec d’un tri, qui ne repasse que dans une heure. */
  let erreurDuTri: string | undefined
  /** De même pour le compactage du journal, qui ne dépend pas du partage. */
  let erreurDuJournal: string | undefined
  let chargement: Promise<void> | null = null
  let releve: Promise<void> | null = null
  let minuteur: { annuler: () => void } | null = null
  let arrete = false
  /** Mes envois dont la vue a reçu la réponse : ils n'ont plus rien à apprendre. */
  const reponsesLues = new Set<string>()
  let dernierCompactage: number | null = null
  let dernierRetrait: number | null = null
  const dueDepuis = (dernier: number | null): boolean =>
    dernier === null || maintenant() - dernier >= HEURE_MS
  /** Les écritures du journal, une à une : un compactage n'écrase pas une ligne ajoutée entre-temps. */
  let fileDuJournal: Promise<unknown> = Promise.resolve()
  const aSonTour = <T>(geste: () => Promise<T>): Promise<T> => {
    const fait = fileDuJournal.then(geste)
    fileDuJournal = fait.catch(() => undefined)
    return fait
  }

  const etat = (): EtatDesDemandesRecues => {
    const erreur = erreurDeReleve ?? erreurDuTri ?? erreurDuJournal
    return {
      demandes: [...enAttente.values()].sort((a, b) => a.creeA.localeCompare(b.creeA)),
      toutAccepter,
      autorises: [...autorises],
      ...(erreur ? { erreur } : {})
    }
  }
  const signaler = (): void => {
    try {
      deps.signaler?.(etat())
    } catch {
      // Une fenêtre fermée ne retient pas une demande.
    }
  }
  const estAutorise = (compte: string): boolean =>
    toutAccepter || autorises.some((c) => c.toLowerCase() === compte.toLowerCase())

  /**
   * Le journal et les réglages de l'accord, lus une fois. Journal illisible : rien de traité.
   * Réglages absents : rien n'a été choisi, tout part. Illisibles : un choix existait, on ne sait
   * plus lequel ; personne n'est autorisé, ce poste demande son accord.
   */
  function charger(): Promise<void> {
    chargement ??= (async () => {
      try {
        for (const brute of (await readFile(journal, 'utf8')).split('\n')) {
          const l = brute.trim() ? ligneLue(brute) : null
          if (!l) continue
          if (l.statut === 'annulee') traitees.delete(cle(l.compte, l.id))
          else traitees.add(cle(l.compte, l.id))
        }
      } catch {
        // Pas encore de journal : aucune demande traitée.
      }
      try {
        const o = objetOuNull(JSON.parse(await readFile(fichierDesAutorises, 'utf8')))
        if (!o) throw new Error('réglages illisibles')
        const comptes = Array.isArray(o.comptes) ? o.comptes : []
        autorises = comptes
          .flatMap((c) => {
            const compte = compteLisible(c)
            return compte ? [compte] : []
          })
          .slice(0, COMPTES_AUTORISES_MAX)
        // Un fichier écrit avant ce réglage ne le porte pas : la valeur par défaut.
        toutAccepter = o.toutAccepter === undefined || o.toutAccepter === true
      } catch (e) {
        autorises = []
        toutAccepter = estAbsent(e)
      }
    })()
    return chargement
  }

  /** Les deux réglages de l'accord, écrits ensemble : changer l'un ne perd jamais l'autre. */
  async function enregistrerLesReglages(comptes: string[], tout: boolean): Promise<void> {
    await mkdir(deps.donnees, { recursive: true })
    await ecrireEntier(
      fichierDesAutorises,
      `${JSON.stringify({ comptes, toutAccepter: tout }, null, 2)}\n`
    )
  }

  function noter(ligne: Omit<LigneDuJournal, 'a'>): Promise<void> {
    return aSonTour(async () => {
      await mkdir(deps.donnees, { recursive: true })
      const complete: LigneDuJournal = { ...ligne, a: new Date(maintenant()).toISOString() }
      await appendFile(journal, `${JSON.stringify(complete)}\n`, 'utf8')
    })
  }

  /** Retire du journal les lignes illisibles et les trop vieilles ; sans date, une ligne reste. */
  function compacterLeJournal(): Promise<void> {
    return aSonTour(async () => {
      const lignes = (await readFile(journal, 'utf8')).split('\n').filter((l) => l.trim())
      const gardees = lignes.filter((brute) => {
        const l = ligneLue(brute)
        return l && !(maintenant() - Date.parse(l.a) >= JOURS_DE_MEMOIRE_DU_JOURNAL * JOUR_MS)
      })
      if (gardees.length < lignes.length)
        await ecrireEntier(journal, gardees.map((l) => `${l}\n`).join(''))
    })
  }

  /** Un vrai dossier, pas un lien : un lien posé chez moi mènerait le retrait chez un autre. */
  const vraiDossier = async (chemin: string): Promise<boolean> =>
    (await lstat(chemin)).isDirectory()

  /**
   * Retire de MON sous-dossier les envois périmés (le destinataire les écarte) et ceux dont la
   * réponse a été lue. Un envoi de moins d'une heure reste : il compte dans la limite d'envois.
   */
  async function retirerMesVieuxEnvois(dossier: string, moi: string): Promise<void> {
    const chezMoi = join(dossier, moi)
    const racine = join(chezMoi, DOSSIER_DES_ENVOIS)
    if (!(await vraiDossier(chezMoi)) || !(await vraiDossier(racine))) return
    /** Le premier fichier refusé : les autres sont quand même retirés, puis l’échec est dit. */
    let echec: unknown
    for (const e of (await readdir(racine, { withFileTypes: true })).slice(0, COLLEGUES_MAX)) {
      // Pour `readdir`, un lien (jonction comprise) n'est pas un dossier.
      const a = e.isDirectory() ? compteLisible(e.name) : null
      if (!a) continue
      for (const nom of await readdir(join(racine, a))) {
        const id = idDuFichier(nom)
        if (!id) continue
        const fichier = join(racine, a, nom)
        try {
          const s = await lstat(fichier)
          if (!s.isFile()) continue
          const d = await lireEnCache(fichier, TAILLE_MAX_D_UNE_DEMANDE, demandeLisible)
          // La date que juge le destinataire ; un fichier illisible n'a que la sienne.
          const age = maintenant() - (d ? Date.parse(d.creeA) : s.mtimeMs)
          const perime = age > JOURS_DE_VALIDITE * JOUR_MS
          if (!perime && !(reponsesLues.has(cle(a, id)) && age >= HEURE_MS)) continue
          await unlink(fichier)
          reponsesLues.delete(cle(a, id))
          lusDuPartage.delete(fichier)
          lusDuPartage.delete(join(dossier, a, DOSSIER_DES_REPONSES, moi, `${id}.json`))
        } catch (e) {
          // Disparu : rien à dire. Tenu ou refusé : repris au prochain passage.
          if (!estAbsent(e)) echec ??= e
        }
      }
    }
    if (echec) throw echec
  }

  /** Écrit la réponse dans MON sous-dossier ; un partage injoignable la garde pour la relève suivante. */
  async function repondre(compte: string, reponse: ReponseEntrePostes): Promise<void> {
    const k = cle(compte, reponse.id)
    reponsesARecrire.set(k, { compte, reponse })
    const ici = deps.ou()
    if (!ici || !(await estUnDossier(ici.dossier))) return
    try {
      const dossier = join(ici.dossier, ici.poste, DOSSIER_DES_REPONSES, compte)
      await mkdir(dossier, { recursive: true })
      await ecrireEntier(
        join(dossier, `${reponse.id}.json`),
        `${JSON.stringify(reponse, null, 2)}\n`
      )
      reponsesARecrire.delete(k)
    } catch {
      // Gardée : la relève suivante la réécrit.
    }
  }

  /** La demande redevient en attente, avec la raison de son échec. */
  function remettre(k: string, d: DemandeRecue, erreur: string): { ok: false; erreur: string } {
    enAttente.set(k, { ...d, erreur })
    return { ok: false, erreur }
  }

  async function lancerLaDemande(
    k: string,
    d: DemandeRecue
  ): Promise<ResultatDeDemande<{ conversationId: string }>> {
    // Retirée AVANT toute attente : un double clic ou la relève ne la font pas partir deux fois.
    enAttente.delete(k)
    enCours.add(k)
    try {
      let conversationId: string
      if ('conversationId' in d.cible) {
        if (!deps.filExiste(d.cible.conversationId))
          return remettre(k, d, `Le fil ${d.cible.conversationId} n'existe pas sur ce poste.`)
        conversationId = d.cible.conversationId
      } else {
        const deja = filsOuverts.get(k)
        if (deja && deps.filExiste(deja)) conversationId = deja
        else {
          const ouvert = deps.ouvrirFil(d.cible.nouveauFil.projet, titreDuFilNeuf(d))
          if (!ouvert.ok) return remettre(k, d, ouvert.erreur)
          conversationId = ouvert.conversationId
          filsOuverts.set(k, conversationId)
        }
      }
      // Notée AVANT le lancement : un redémarrage entre les deux ne la relance jamais.
      try {
        await noter({ compte: d.compte, id: d.id, statut: 'acceptee', conversationId })
      } catch (e) {
        return remettre(k, d, `Journal des demandes non écrit : ${message(e)}`)
      }
      // Pendant le lancement, `enCours` la tient : ni relue, ni acceptée une seconde fois.
      let lance: { ok: boolean; error?: string }
      try {
        lance = await deps.lancer(conversationId, texteDuTour(d))
      } catch (e) {
        lance = { ok: false, error: message(e) }
      }
      if (!lance.ok) {
        await noter({ compte: d.compte, id: d.id, statut: 'annulee' }).catch(() => undefined)
        return remettre(k, d, `Le tour n'a pas pu partir : ${lance.error ?? 'raison inconnue'}`)
      }
      traitees.add(k)
      filsOuverts.delete(k)
      await repondre(d.compte, {
        format: FORMAT_DES_REPONSES,
        id: d.id,
        statut: 'acceptee',
        conversationId,
        a: new Date(maintenant()).toISOString()
      })
      return { ok: true, conversationId }
    } finally {
      enCours.delete(k)
    }
  }

  /** La demande en attente que la vue désigne, ou la raison de ne rien faire. */
  function designee(
    compteBrut: unknown,
    idBrut: unknown
  ): { k: string; d: DemandeRecue } | { ok: false; erreur: string } {
    const compte = compteLisible(compteBrut)
    const id = identifiantLisible(idBrut)
    if (!compte || !id) return { ok: false, erreur: 'Demande inconnue.' }
    const k = cle(compte, id)
    const d = enAttente.get(k)
    if (d) return { k, d }
    if (enCours.has(k)) return { ok: false, erreur: 'Cette demande est déjà en train de partir.' }
    if (traitees.has(k)) return { ok: false, erreur: 'Cette demande a déjà reçu une réponse.' }
    return { ok: false, erreur: 'Demande inconnue ou expirée.' }
  }

  const fraiche = (creeA: string): boolean => {
    const t = Date.parse(creeA)
    const n = maintenant()
    return Number.isFinite(t) && n - t <= JOURS_DE_VALIDITE * JOUR_MS && t - n <= AVANCE_MAX_MS
  }

  /** Une demande d'un fichier du partage, ou `null` : lien, dossier, trop gros, illisible. */
  async function lireUneDemande(fichier: string): Promise<DemandeEntrePostes | null> {
    try {
      // `lstat` : un lien posé sur le partage ne fait pas lire un fichier de ce poste.
      const s = await lstat(fichier)
      const empreinte = `${s.mtimeMs}:${s.size}`
      if (ecartes.get(fichier) === empreinte) return null
      const d =
        s.isFile() && s.size <= TAILLE_MAX_D_UNE_DEMANDE
          ? demandeLisible(await readFile(fichier, 'utf8'))
          : null
      if (!d) ecartes.set(fichier, empreinte)
      return d
    } catch {
      return null
    }
  }

  async function relire(): Promise<void> {
    await charger()
    if (dueDepuis(dernierCompactage)) {
      dernierCompactage = maintenant()
      const avant = erreurDuJournal
      try {
        await compacterLeJournal()
        erreurDuJournal = undefined
      } catch (e) {
        // Pas encore de journal : rien à compacter. Sinon l’échec est gardé, repris dans une heure.
        erreurDuJournal = estAbsent(e)
          ? undefined
          : `Journal des demandes non compacté : ${message(e)}`
      }
      if (erreurDuJournal !== avant) signaler()
    }
    let change = false
    // Une demande en attente devenue trop vieille n'est plus présentée.
    for (const [k, d] of enAttente)
      if (!fraiche(d.creeA)) {
        enAttente.delete(k)
        change = true
      }
    const ici = deps.ou()
    const moi = ici && compteLisible(ici.poste)
    if (!ici || !moi) {
      erreurDeReleve = undefined
      erreurDuTri = undefined
      if (enAttente.size > 0) {
        enAttente.clear()
        change = true
      }
      if (change) signaler()
      return
    }
    for (const { compte, reponse } of [...reponsesARecrire.values()])
      await repondre(compte, reponse)
    let entrees
    try {
      entrees = await readdir(ici.dossier, { withFileTypes: true })
      erreurDeReleve = undefined
    } catch (e) {
      // Partage injoignable : les demandes déjà lues restent, rien n'est perdu.
      erreurDeReleve = `Dossier du Board injoignable : ${message(e)}`
      if (change) signaler()
      return
    }
    const comptes = entrees
      .filter((e) => e.isDirectory() && e.name.toLowerCase() !== moi.toLowerCase())
      .flatMap((e) => {
        const compte = compteLisible(e.name)
        return compte ? [compte] : []
      })
      .sort((a, b) => a.localeCompare(b))
      .slice(0, COLLEGUES_MAX)
    /** Les expéditeurs relus en entier, et les demandes vues chez eux : une demande retirée disparaît. */
    const relus = new Set<string>()
    const vues = new Set<string>()
    for (const compte of comptes) {
      const dossier = join(ici.dossier, compte, DOSSIER_DES_ENVOIS, moi)
      let noms: string[]
      try {
        noms = await readdir(dossier)
      } catch (e) {
        if (estAbsent(e)) relus.add(compte.toLowerCase())
        continue
      }
      relus.add(compte.toLowerCase())
      let lues = 0
      for (const nom of noms.sort()) {
        const id = idDuFichier(nom)
        if (!id) continue
        const k = cle(compte, id)
        vues.add(k)
        // Déjà traitée, déjà en attente (la première lecture gagne) ou en train de partir.
        if (traitees.has(k) || enAttente.has(k) || enCours.has(k)) continue
        if (lues >= DEMANDES_LUES_PAR_RELEVE_MAX) continue
        lues += 1
        const d = await lireUneDemande(join(dossier, nom))
        if (!d || d.id !== id || !fraiche(d.creeA)) continue
        // Le dossier dit d'où elle vient et à qui elle va : un fichier qui dit autre chose ment.
        if (d.de.compte.toLowerCase() !== compte.toLowerCase()) continue
        if (d.a.toLowerCase() !== moi.toLowerCase()) continue
        if (traitees.has(k) || enAttente.has(k) || enCours.has(k)) continue
        enAttente.set(k, {
          compte,
          nom: nomDuCollegue(compte, d.de.nom),
          id,
          texte: d.texte,
          cible: d.cible,
          creeA: d.creeA,
          recueA: maintenant()
        })
        change = true
      }
    }
    for (const [k, d] of enAttente)
      if (relus.has(d.compte.toLowerCase()) && !vues.has(k)) {
        enAttente.delete(k)
        change = true
      }
    // L'accord donné d'avance : seule la liste locale le donne, jamais un fichier du partage.
    // Un seul essai : une demande dont le départ a échoué (`erreur`) attend le clic, sinon chaque
    // relève la relancerait et noterait au journal « acceptee » puis « annulee » toutes les 10 s.
    for (const [k, d] of [...enAttente])
      if (estAutorise(d.compte) && !d.erreur && enAttente.get(k) === d) {
        await lancerLaDemande(k, d)
        change = true
      }
    if (change) signaler()
    // En dernier : les demandes arrivées n'attendent pas le ménage.
    if (dueDepuis(dernierRetrait)) {
      dernierRetrait = maintenant()
      const avant = erreurDuTri
      try {
        await retirerMesVieuxEnvois(ici.dossier, moi)
        erreurDuTri = undefined
      } catch (e) {
        // Aucun envoi encore : rien à retirer. Sinon l'échec est gardé pour la vue.
        erreurDuTri = estAbsent(e) ? undefined : `Anciens envois non retirés : ${message(e)}`
      }
      if (erreurDuTri !== avant) signaler()
    }
  }

  function relever(): Promise<void> {
    releve ??= relire()
      .catch(() => undefined)
      .finally(() => {
        releve = null
      })
    return releve
  }

  /** Mes envois de la dernière heure ; relus une fois sur le partage, un redémarrage ne les oublie pas. */
  async function envoisDeLHeure(racine: string): Promise<number[]> {
    if (!envoisRecents) {
      const lus: number[] = []
      try {
        for (const e of (await readdir(racine, { withFileTypes: true })).slice(0, COLLEGUES_MAX)) {
          if (!e.isDirectory()) continue
          for (const nom of await readdir(join(racine, e.name))) {
            if (!idDuFichier(nom)) continue
            const s = await stat(join(racine, e.name, nom))
            if (maintenant() - s.mtimeMs < HEURE_MS) lus.push(s.mtimeMs)
          }
        }
      } catch {
        // Aucun envoi encore : le compteur part de zéro.
      }
      envoisRecents ??= lus
    }
    envoisRecents = envoisRecents.filter((t) => maintenant() - t < HEURE_MS)
    return envoisRecents
  }

  /** Un fichier du partage relu seulement s'il a changé ; `null` = absent, trop gros ou illisible. */
  async function lireEnCache<T>(
    fichier: string,
    taille: number,
    lisible: (contenu: string) => T | null
  ): Promise<T | null> {
    try {
      const s = await lstat(fichier)
      if (!s.isFile() || s.size > taille) return null
      const empreinte = `${s.mtimeMs}:${s.size}`
      const vu = lusDuPartage.get(fichier)
      if (vu?.empreinte === empreinte) return vu.valeur as T | null
      const valeur = lisible(await readFile(fichier, 'utf8'))
      lusDuPartage.set(fichier, { empreinte, valeur })
      return valeur
    } catch {
      return null
    }
  }

  return {
    demarrer() {
      if (arrete || minuteur) return
      const tour = (): void => {
        void relever().finally(() => {
          if (!arrete) minuteur = planifier(tour, delaiMs)
        })
      }
      minuteur = { annuler: () => undefined }
      tour()
    },
    arreter() {
      arrete = true
      minuteur?.annuler()
      minuteur = null
    },
    relever,
    async envoyer(aBrut, texteBrut, cibleBrute) {
      const ici = deps.ou()
      if (!ici) return { ok: false, erreur: 'Aucun dossier du Board choisi sur ce poste.' }
      const moi = compteLisible(ici.poste)
      if (!moi)
        return {
          ok: false,
          erreur: `Le dossier de ce poste (« ${ici.poste} ») n'a pas un nom que les collègues peuvent lire.`
        }
      const a = compteLisible(aBrut)
      if (!a) return { ok: false, erreur: 'Destinataire illisible.' }
      if (a.toLowerCase() === moi.toLowerCase())
        return { ok: false, erreur: 'Une demande part vers un collègue, pas vers ce poste.' }
      if (typeof texteBrut !== 'string' || !texteBrut.trim())
        return { ok: false, erreur: 'La demande est vide.' }
      if (texteBrut.length > TEXTE_D_ENVOI_MAX)
        return {
          ok: false,
          erreur: `Demande trop longue : ${texteBrut.length} caractères, ${TEXTE_D_ENVOI_MAX} au plus.`
        }
      const id = idAleatoire()
      // Relue comme le destinataire la relira : ce qui part est ce qu'il pourra lire.
      const demande = demandeLisible({
        format: FORMAT_DES_DEMANDES,
        id,
        de: { compte: moi, nom: deps.nom() },
        a,
        creeA: new Date(maintenant()).toISOString(),
        texte: texteBrut,
        cible: cibleBrute
      })
      if (!demande)
        return {
          ok: false,
          erreur:
            'Destination illisible : un fil du collègue, ou un fil neuf dans un de ses projets.'
        }
      if (!(await estUnDossier(ici.dossier)))
        return { ok: false, erreur: `Dossier du Board introuvable ou injoignable : ${ici.dossier}` }
      const racine = join(ici.dossier, moi, DOSSIER_DES_ENVOIS)
      const recents = await envoisDeLHeure(racine)
      if (recents.length >= ENVOIS_PAR_HEURE_MAX) {
        const libre = new Date(Math.min(...recents) + HEURE_MS)
        return {
          ok: false,
          erreur: `${ENVOIS_PAR_HEURE_MAX} demandes envoyées dans l'heure : la suivante pourra partir à ${libre.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`
        }
      }
      // Réservée avant l'écriture : deux envois simultanés ne passent pas tous deux la limite.
      const moment = maintenant()
      recents.push(moment)
      try {
        const dossier = join(racine, a)
        await mkdir(dossier, { recursive: true })
        await ecrireEntier(join(dossier, `${id}.json`), `${JSON.stringify(demande, null, 2)}\n`)
      } catch (e) {
        envoisRecents = (envoisRecents ?? []).filter((t) => t !== moment)
        return { ok: false, erreur: `Demande non écrite sur le partage : ${message(e)}` }
      }
      return { ok: true, id }
    },
    async recues() {
      await charger()
      return etat()
    },
    async accepter(compte, id) {
      await charger()
      const cible = designee(compte, id)
      if (!('k' in cible)) return cible
      if (!deps.ou())
        return { ok: false, erreur: 'Aucun dossier du Board : la réponse ne pourrait pas partir.' }
      const r = await lancerLaDemande(cible.k, cible.d)
      signaler()
      return r
    },
    async refuser(compte, id) {
      await charger()
      const cible = designee(compte, id)
      if (!('k' in cible)) return cible
      const { k, d } = cible
      enAttente.delete(k)
      try {
        await noter({ compte: d.compte, id: d.id, statut: 'refusee' })
      } catch (e) {
        enAttente.set(k, d)
        return { ok: false, erreur: `Journal des demandes non écrit : ${message(e)}` }
      }
      traitees.add(k)
      await repondre(d.compte, {
        format: FORMAT_DES_REPONSES,
        id: d.id,
        statut: 'refusee',
        a: new Date(maintenant()).toISOString()
      })
      signaler()
      return { ok: true }
    },
    async mesEnvois() {
      const ici = deps.ou()
      const moi = ici && compteLisible(ici.poste)
      if (!ici || !moi) return { envois: [] }
      const racine = join(ici.dossier, moi, DOSSIER_DES_ENVOIS)
      let destinataires
      try {
        destinataires = await readdir(racine, { withFileTypes: true })
      } catch (e) {
        return estAbsent(e)
          ? { envois: [] }
          : { envois: [], erreur: `Dossier du Board injoignable : ${message(e)}` }
      }
      const envois: EnvoiSuivi[] = []
      for (const e of destinataires.slice(0, COLLEGUES_MAX)) {
        const a = e.isDirectory() ? compteLisible(e.name) : null
        if (!a) continue
        let noms: string[]
        try {
          noms = await readdir(join(racine, a))
        } catch {
          continue
        }
        for (const nom of noms) {
          const id = idDuFichier(nom)
          if (!id) continue
          const d = await lireEnCache(
            join(racine, a, nom),
            TAILLE_MAX_D_UNE_DEMANDE,
            demandeLisible
          )
          if (!d || d.id !== id) continue
          // Sa réponse est dans SON sous-dossier : relue comme une donnée, jamais crue sur un autre id.
          const r = await lireEnCache(
            join(ici.dossier, a, DOSSIER_DES_REPONSES, moi, `${id}.json`),
            TAILLE_MAX_D_UNE_REPONSE,
            reponseLisible
          )
          const reponse = r && r.id === id ? r : null
          envois.push({
            id,
            a,
            texte: d.texte,
            cible: d.cible,
            creeA: d.creeA,
            statut: reponse?.statut ?? 'envoyee',
            ...(reponse?.statut === 'acceptee' && reponse.conversationId
              ? { conversationId: reponse.conversationId }
              : {}),
            ...(reponse ? { reponduA: reponse.a } : {})
          })
        }
      }
      envois.sort((x, y) => y.creeA.localeCompare(x.creeA))
      const rendus = envois.slice(0, ENVOIS_SUIVIS_MAX)
      // Lue = rendue : une réponse coupée de la liste n’a rien appris à personne.
      for (const e of rendus) if (e.reponduA) reponsesLues.add(cle(e.a, e.id))
      return { envois: rendus }
    },
    async autoriserSansDemander(compteBrut, actif) {
      await charger()
      const compte = compteLisible(compteBrut)
      if (!compte || typeof actif !== 'boolean') return { ok: false, erreur: 'Compte illisible.' }
      const autres = autorises.filter((c) => c.toLowerCase() !== compte.toLowerCase())
      if (actif && autres.length >= COMPTES_AUTORISES_MAX)
        return { ok: false, erreur: `${COMPTES_AUTORISES_MAX} comptes autorisés au plus.` }
      const suivants = actif ? [...autres, compte].sort((x, y) => x.localeCompare(y)) : autres
      try {
        await enregistrerLesReglages(suivants, toutAccepter)
      } catch (e) {
        return { ok: false, erreur: `Liste non enregistrée : ${message(e)}` }
      }
      autorises = suivants
      signaler()
      return { ok: true, autorises: [...autorises] }
    },
    async accepterToutSansDemander(actif) {
      await charger()
      if (typeof actif !== 'boolean') return { ok: false, erreur: 'Réglage illisible.' }
      try {
        await enregistrerLesReglages(autorises, actif)
      } catch (e) {
        return { ok: false, erreur: `Réglage non enregistré : ${message(e)}` }
      }
      // Les demandes qui attendaient partent à la relève suivante, sans autre geste.
      toutAccepter = actif
      signaler()
      return { ok: true, toutAccepter }
    }
  }
}
