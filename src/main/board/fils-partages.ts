/**
 * LES FILS DU POSTE SUR LE PARTAGE DU BOARD, ET CEUX DES COLLÈGUES (plan « Vue Équipe », lot 1).
 *
 * Demande : une vue « Équipe » pour lire les fils des collègues. Ce module :
 *  - recopie les fils de CE poste dans `<dossier du Board>\<compte>\fils\` : `index.json` et un
 *    `<conversationId>.json` par fil (formats de `src/shared/fils-partages.ts`). Seulement les fils
 *    des projets que le Board partage déjà (`projets`, `null` = tous), touchés depuis 14 jours, 200
 *    au plus, leurs 200 derniers messages en texte seul — ni sortie d'outil, ni pièce jointe ;
 *  - n'écrit QUE dans le sous-dossier du poste : un fil sorti de la sélection y est retiré, et
 *    « Partager mes fils » coupé laisse un index vide marqué `coupe` ;
 *  - relit les fils des AUTRES sous-dossiers : l'index d'abord, un fil entier à la demande, chaque
 *    champ contrôlé (`filLisible`, `indexLisible`) comme `board-collegues.ts` le fait des Boards ;
 *  - dépose dans l'index le quota que la barre du poste montre (`quotaDuReleve`), pour que les
 *    collègues voient ce qu'il lui reste avant de lui écrire.
 *
 * Un partage réseau peut être lent ou injoignable (hors VPN) : rien ici ne bloque ni ne lève, un
 * échec est gardé et affichable, et deux passages d'écriture sont espacés d'au moins
 * `DELAI_ENTRE_PASSAGES_MS`. Un fil inchangé (même date, même titre, même projet) n'est pas relu
 * dans le magasin, et un fil dont le contenu n'a pas bougé n'est pas réécrit.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PersistedChatPart } from '../../shared/chat-turn'
import { fenetreDeLaBarre, type ModelQuotaSnapshot } from '../../shared/model-quotas'
import {
  DOSSIER_DES_FILS,
  FICHIER_INDEX_DES_FILS,
  FILS_PARTAGES_MAX,
  FORMAT_DES_FILS,
  JOURS_DES_FILS_PARTAGES,
  MESSAGES_PAR_FIL_MAX,
  CLE_DE_PROJET_MAX,
  LIBELLE_DE_PROJET_MAX,
  TAILLE_MAX_D_UN_FIL,
  TAILLE_MAX_DE_L_INDEX,
  TEXTE_DE_MESSAGE_MAX,
  TITRE_DE_FIL_MAX,
  compteLisible,
  filLisible,
  identifiantLisible,
  indexLisible,
  etatPartageDuLot,
  lotLu,
  type EtatDuLotPartage,
  type EtatDuPartageDesFils,
  type FilDeLIndex,
  type FilPartage,
  type FilsDUnCollegue,
  type IndexDesFils,
  type MessagePartage,
  type PosteDuPartage,
  type LotDuFilPartage,
  type ModeleDuFilPartage,
  type ProjetDuFilPartage,
  type QuotaDuPoste,
  type ReglagesDuPoste,
  type ResultatCopieDUnFil
} from '../../shared/fils-partages'
import { issueSelonLaReponse, lotSelonSaDemande } from '../../shared/plan-de-lots'
import { estCheminDeDossier } from '../../shared/project-path'
import { nomDuCollegue } from './board-collegues'
import { estUnDossier } from '../fichiers/dossiers'

/** Le titre que le plan donne au fil d'un lot (« Lot 2/6 — … »), seul fil où chercher son plan. */
const TITRE_DE_LOT = /^(?:Lot|Batch)\s+\d+\s*\/\s*\d+/i

/**
 * Un lot dont le fil n'a pas encore de réponse tourne s'il a bougé dans l'heure ; au-delà, il s'est
 * arrêté en route (app fermée, tour coupé). Un tour de lot dure rarement plus.
 */
export const LOT_SANS_REPONSE_EN_COURS_MS = 3_600_000

/** Ce que le fichier du fil d'un lot dit : son rangement (`null` s'il n'en dit rien) et son issue. */
interface LuDansLeFilDuLot {
  lot: LotDuFilPartage | null
  /** L'issue de sa dernière réponse ; absente quand il attend encore la sienne. */
  issue?: EtatDuLotPartage
}

export const DELAI_ENTRE_PASSAGES_MS = 30_000
export const DELAI_ENTRE_LECTURES_MS = 15_000
export const COLLEGUES_MAX = 50
const JOUR_MS = 86_400_000

// ———————————————————————————————————————————————————————————————— ce qui est lu du magasin

/** Ce que le magasin des conversations dit d'un fil sans ses messages (`ConversationResume`). */
export interface ResumeDUnFilAPartager {
  id: string
  title: string
  updatedAt: number
  /** Fil marqué privé (titre masqué au village) : ses messages ne partent jamais. */
  prive?: boolean
}

/** Un message du magasin (`Msg`), réduit à ce qui peut partir. */
export interface MessageDuMagasin {
  messageId?: string
  role: 'user' | 'assistant'
  content: string
  ts: number
  parts?: PersistedChatPart[]
}

/** Le magasin des conversations, vu d'ici : la liste sans messages, un fil entier à la demande. */
export interface SourceDesFils<R extends ResumeDUnFilAPartager = ResumeDUnFilAPartager> {
  /** Du plus récemment touché au moins récent, archivés compris. */
  listResumes: () => readonly R[]
  get: (id: string) => { messages: readonly MessageDuMagasin[] } | undefined
}

/** Ce que l'écrivain lit du réglage du Board, AU MOMENT d'écrire : un changement compte aussitôt. */
export interface ReglageDesFils {
  /** Le dossier du Board ; `null` = aucun, rien n'est écrit. */
  dossier: string | null
  /** Les projets partagés par le Board (`null` = tous). */
  projets: readonly string[] | null
  /** « Partager mes fils ». */
  partager: boolean
  /** Le compte Windows et le nom choisi, écrits dans chaque fichier. */
  poste: PosteDuPartage
}

const iso = (ms: number): string => new Date(ms).toISOString()
const HEURE_MS = 3_600_000

/**
 * Le quota que la barre sous la saisie montre pour Claude, tel qu'il part sur le partage : la même
 * fenêtre (`fenetreDeLaBarre`), la 5 h, ou la plus basse des autres quand Claude ne publie pas de
 * 5 h, sous le nom que le fournisseur lui donne (« 7 j »). Rien ne part sans fenêtre au plafond connu.
 */
export function quotaDuReleve(releve: ModelQuotaSnapshot | undefined): QuotaDuPoste | undefined {
  const choix = fenetreDeLaBarre(releve, 'claude')
  if (!choix || !Number.isFinite(choix.fenetre.remainingPercent)) return undefined
  const { fenetre, mesureA } = choix
  return {
    restant: Math.round(Math.min(100, Math.max(0, fenetre.remainingPercent))),
    fenetre: fenetre.label || fenetre.id,
    ...(fenetre.resetsAt ? { recharge: fenetre.resetsAt } : {}),
    mesureA
  }
}

/**
 * Ce que le poste partage de ses réglages, pour que l'en-tête de son fil, chez un collègue, montre
 * son modèle et ses comptes : le modèle de l'application, chaque compte Claude sous son étiquette
 * (sinon « Compte N », son rang) avec son offre, et les fournisseurs de son catalogue. Jamais
 * l'adresse d'un compte : une adresse personnelle n'a rien à faire sur la GED.
 */
export function reglagesDuPostePartages(p: {
  orchestrateur: ModeleDuFilPartage
  /** `email` est lu avec le compte, jamais repris. */
  comptes: readonly { id: string; label?: string; email?: string; subscriptionType?: string }[]
  compteActif: string
  fournisseurs: readonly string[]
}): ReglagesDuPoste {
  const { provider, model, reasoningEffort } = p.orchestrateur
  const comptes = p.comptes.map((c, rang) => {
    const offre = c.subscriptionType?.trim()
    return { id: c.id, nom: c.label?.trim() || `Compte ${rang + 1}`, ...(offre ? { offre } : {}) }
  })
  const fournisseurs = [...new Set(p.fournisseurs)]
  return {
    modeleParDefaut: {
      provider,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {})
    },
    ...(comptes.length
      ? {
          comptes: {
            comptes,
            ...(comptes.some((c) => c.id === p.compteActif) ? { actif: p.compteActif } : {})
          }
        }
      : {}),
    ...(fournisseurs.length ? { fournisseurs } : {})
  }
}

/**
 * Le texte d'un message tel qu'il part : pour une réponse, ses seules parts de texte (les sorties
 * d'outil, artefacts et erreurs restent sur le poste) ; sans parts, son contenu. Les pièces jointes
 * ne sont jamais lues.
 */
export function texteDuMessage(m: MessageDuMagasin): string {
  if (m.role === 'assistant' && Array.isArray(m.parts) && m.parts.length > 0)
    return m.parts
      .flatMap((p) => (p.kind === 'text' && typeof p.text === 'string' && p.text ? [p.text] : []))
      .join('\n')
  return typeof m.content === 'string' ? m.content : ''
}

/** Les messages d'un fil qui partent : texte non vide, 200 derniers, chacun borné. */
export function messagesPartages(
  conversationId: string,
  messages: readonly MessageDuMagasin[]
): MessagePartage[] {
  const sortie: MessagePartage[] = []
  const vus = new Set<string>()
  messages.forEach((m, rang) => {
    if (m.role !== 'user' && m.role !== 'assistant') return
    const texte = texteDuMessage(m)
    if (!texte.trim() || !Number.isFinite(m.ts)) return
    // Un id de message qui ne peut pas nommer une ligne sûre prend son rang dans le fil.
    const id = identifiantLisible(m.messageId) ?? `${conversationId}-${rang + 1}`
    if (vus.has(id)) return
    vus.add(id)
    sortie.push({
      id,
      role: m.role,
      texte:
        texte.length > TEXTE_DE_MESSAGE_MAX
          ? `${texte.slice(0, TEXTE_DE_MESSAGE_MAX - 1)}…`
          : texte,
      date: iso(m.ts)
    })
  })
  return sortie.slice(-MESSAGES_PAR_FIL_MAX)
}

/** Les fils qui partent : projet partagé, touchés depuis 14 jours, non privés, 200 plus récents. */
export function filsASelectionner<R extends ResumeDUnFilAPartager>(
  resumes: readonly R[],
  projets: readonly string[] | null,
  projetDuFil: (resume: R) => ProjetDuFilPartage | undefined,
  maintenant: number
): { resume: R; projet: ProjetDuFilPartage }[] {
  const depuis = maintenant - JOURS_DES_FILS_PARTAGES * JOUR_MS
  const coches = projets === null ? null : new Set(projets)
  const retenus: { resume: R; projet: ProjetDuFilPartage }[] = []
  for (const resume of [...resumes].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (retenus.length >= FILS_PARTAGES_MAX) break
    if (!(resume.updatedAt >= depuis) || resume.prive || !identifiantLisible(resume.id)) continue
    const projet = projetDuFil(resume)
    // Liste blanche, comme le Board : un fil dont le projet est illisible ne part pas. Une clé
    // trop longue serait refusée par les collègues (`indexLisible`) : elle ne part pas non plus.
    if (!projet || (coches && !coches.has(projet.cle))) continue
    if (!projet.cle.trim() || projet.cle.length > CLE_DE_PROJET_MAX) continue
    const libelle = titreDuFil(projet.libelle).slice(0, LIBELLE_DE_PROJET_MAX) || projet.cle
    retenus.push({ resume, projet: { cle: projet.cle, libelle } })
  }
  return retenus
}

/** Un titre d'une ligne, borné : celui de la liste des fils. */
function titreDuFil(titre: string): string {
  const propre = titre.replace(/\s+/g, ' ').trim()
  return propre.length > TITRE_DE_FIL_MAX ? `${propre.slice(0, TITRE_DE_FIL_MAX - 1)}…` : propre
}

/**
 * Le fil tel qu'il part, sans sa date d'écriture. Au-delà de `TAILLE_MAX_D_UN_FIL`, ses messages
 * les plus anciens sont retirés : la place va aux plus récents.
 */
export function filAPartager(
  resume: ResumeDUnFilAPartager,
  projet: ProjetDuFilPartage,
  messages: MessagePartage[],
  poste: PosteDuPartage
): Omit<FilPartage, 'enregistreA'> {
  const fil = {
    format: FORMAT_DES_FILS,
    conversationId: resume.id,
    titre: titreDuFil(resume.title),
    projet,
    poste,
    messages
  } satisfies Omit<FilPartage, 'enregistreA'>
  // Chaque message mesuré une fois : 200 messages de 20 000 caractères ne se resérialisent pas 200 fois.
  const tailles = messages.map((m) => Buffer.byteLength(JSON.stringify(m), 'utf8') + 8)
  let total = Buffer.byteLength(JSON.stringify({ ...fil, messages: [] }), 'utf8') + 200
  for (const t of tailles) total += t
  let retires = 0
  while (retires < messages.length && total > TAILLE_MAX_D_UN_FIL) total -= tailles[retires++]
  return retires ? { ...fil, messages: messages.slice(retires) } : fil
}

const empreinteDe = (corps: string): string => createHash('sha1').update(corps).digest('hex')

/** Écrit en entier ou pas du tout : un lecteur du partage ne voit jamais un fichier à moitié écrit. */
async function ecrireEntier(fichier: string, contenu: string): Promise<void> {
  const provisoire = `${fichier}.${process.pid}.tmp`
  await writeFile(provisoire, contenu, 'utf8')
  try {
    await rename(provisoire, fichier)
  } catch (erreur) {
    await rm(provisoire, { force: true }).catch(() => undefined)
    throw erreur
  }
}

/** Un fichier de fil de ce poste : `<id>.json`, jamais l'index ni un provisoire. */
function idDuFichier(nom: string): string | null {
  if (!nom.endsWith('.json') || nom === FICHIER_INDEX_DES_FILS) return null
  return identifiantLisible(nom.slice(0, -'.json'.length))
}

// ———————————————————————————————————————————————————————————————— l'écrivain

export interface PartageDesFils {
  /** Lance le passage régulier (toutes les `delaiMs`) ; à appeler quand tous les fils sont chargés. */
  demarrer: () => void
  /** Le réglage a changé (interrupteur, projets, nom, dossier) : le prochain passage permis le suit. */
  reglageChange: () => void
  /** Le fil est dans l'index du dernier passage réussi : un collègue le voit, il peut le régler. */
  partageLeFil: (conversationId: string) => boolean
  etat: () => EtatDuPartageDesFils
  /** À l'arrêt de l'app : plus aucun passage ni minuteur. */
  arreter: () => void
  /** Pour les tests : attend la fin du passage en cours et de celui qui attend sans délai. */
  attendre: () => Promise<void>
}

export function creerPartageDesFils<R extends ResumeDUnFilAPartager>(deps: {
  reglage: () => ReglageDesFils
  /** Le sous-dossier du poste (`sousDossierDuPoste`), le même que celui de `board.json`. */
  sousDossier: string
  source: SourceDesFils<R>
  /** Le projet du fil, calculé comme sur le Board : même clé que les projets partagés. */
  projetDuFil: (resume: R) => ProjetDuFilPartage | undefined
  maintenant?: () => number
  delaiMs?: number
  planifier?: (fn: () => void, ms: number) => { annuler: () => void }
  /** L'écriture atomique ; remplacée par les tests pour simuler un partage en panne. */
  ecrire?: (fichier: string, contenu: string) => Promise<void>
  /** Le quota que la barre du poste montre, lu à chaque passage ; absent = aucun quota ne part. */
  quota?: () => QuotaDuPoste | undefined
  /** Le plan dont le fil est un lot, relu à chaque passage : les collègues rangent ses lots sous lui. */
  lotDuFil?: (conversationId: string) => LotDuFilPartage | undefined
  /**
   * Le modèle et le compte que le fil s'est choisis, relus à chaque passage : l'en-tête de son fil,
   * chez un collègue, les montre, et un choix qu'il y fait revient ici (`reglages-entre-postes.ts`).
   */
  reglageDuFil?: (resume: R) => Pick<FilDeLIndex, 'modele' | 'compte'> | undefined
  /** Le modèle par défaut, les comptes et les fournisseurs du poste, relus à chaque passage. */
  reglagesDuPoste?: () => ReglagesDuPoste
}): PartageDesFils {
  const maintenant = deps.maintenant ?? Date.now
  const delaiMs = deps.delaiMs ?? DELAI_ENTRE_PASSAGES_MS
  const ecrireFichier = deps.ecrire ?? ecrireEntier
  const planifier =
    deps.planifier ??
    ((fn: () => void, ms: number): { annuler: () => void } => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return { annuler: () => clearTimeout(t) }
    })

  /** Par fil écrit : sa clé rapide (date, titre, projet, poste), l'empreinte de son corps, sa ligne. */
  let ecrits = new Map<string, { cle: string; empreinte?: string; ligne: FilDeLIndex }>()
  /** Le dossier `fils` de ces écrits, et l'empreinte de l'index écrit : un autre dossier repart de zéro. */
  let connu: { dossier: string; index?: string } | null = null
  let aFaire = false
  let passage: Promise<void> | null = null
  let minuteur: { annuler: () => void } | null = null
  let battement: { annuler: () => void } | null = null
  let dernierPassage = Number.NEGATIVE_INFINITY
  let dernier: EtatDuPartageDesFils['dernier']
  let erreur: string | undefined
  let arrete = false

  const lireReglage = (): ReglageDesFils | null => {
    try {
      return deps.reglage()
    } catch {
      return null
    }
  }
  const lireQuota = (): QuotaDuPoste | undefined => {
    try {
      return deps.quota?.()
    } catch {
      return undefined
    }
  }
  const lireLot = (conversationId: string): LotDuFilPartage | undefined => {
    try {
      return deps.lotDuFil?.(conversationId)
    } catch {
      return undefined
    }
  }
  const lireReglageDuFil = (resume: R | undefined): Pick<FilDeLIndex, 'modele' | 'compte'> => {
    try {
      const r = resume && deps.reglageDuFil?.(resume)
      return {
        ...(r?.modele ? { modele: r.modele } : {}),
        ...(r?.compte ? { compte: r.compte } : {})
      }
    } catch {
      return {}
    }
  }
  const lireReglagesDuPoste = (): ReglagesDuPoste => {
    try {
      return deps.reglagesDuPoste?.() ?? {}
    } catch {
      return {}
    }
  }
  /** Les fils du dernier passage réussi : seuls eux se règlent depuis un autre poste. */
  let partages = new Set<string>()
  const dossierDesFils = (r: ReglageDesFils | null): string | null =>
    r?.dossier ? join(r.dossier, deps.sousDossier, DOSSIER_DES_FILS) : null

  /** Au premier passage dans ce dossier : ce que l'index déjà écrit dit des fils (après un redémarrage). */
  async function relireMonIndex(dossier: string): Promise<void> {
    ecrits = new Map()
    connu = { dossier }
    try {
      const index = indexLisible(await readFile(join(dossier, FICHIER_INDEX_DES_FILS), 'utf8'))
      for (const ligne of index?.fils ?? []) ecrits.set(ligne.conversationId, { cle: '', ligne })
    } catch {
      // Pas encore d'index : tout sera écrit.
    }
  }

  async function passer(): Promise<void> {
    const r = lireReglage()
    const ici = dossierDesFils(r)
    if (!r || !r.dossier || !ici) {
      erreur = undefined
      // Plus de dossier : plus aucun collègue ne voit mes fils, aucun ne les règle.
      partages = new Set()
      return
    }
    try {
      if (!(await estUnDossier(r.dossier)))
        throw new Error(`Dossier introuvable ou injoignable : ${r.dossier}`)
      await mkdir(ici, { recursive: true })
      if (connu?.dossier !== ici) await relireMonIndex(ici)
      // Ce qui est déjà sur le partage : un fil inchangé dont le fichier a disparu est réécrit.
      const presents = new Set(await readdir(ici))
      const instant = maintenant()
      const poste = r.poste
      const selection = r.partager
        ? filsASelectionner(deps.source.listResumes(), r.projets, deps.projetDuFil, instant)
        : []
      const lignes: FilDeLIndex[] = []
      const gardes = new Set<string>()
      for (const { resume, projet } of selection) {
        const derniereActivite = iso(resume.updatedAt)
        const cle = JSON.stringify([derniereActivite, resume.title, projet, poste])
        const avant = ecrits.get(resume.id)
        // Après un redémarrage, la ligne de l'index déjà écrit suffit si rien n'a bougé depuis.
        const inchange =
          avant &&
          (avant.cle === cle ||
            (avant.cle === '' &&
              avant.ligne.derniereActivite === derniereActivite &&
              avant.ligne.titre === titreDuFil(resume.title) &&
              avant.ligne.projet.cle === projet.cle &&
              avant.ligne.projet.libelle === projet.libelle))
        if (avant && inchange && presents.has(`${resume.id}.json`)) {
          lignes.push(avant.ligne)
          gardes.add(resume.id)
          continue
        }
        const entier = deps.source.get(resume.id)
        if (!entier) continue
        const fil = filAPartager(
          resume,
          projet,
          messagesPartages(resume.id, entier.messages),
          poste
        )
        const corps = JSON.stringify(fil)
        const empreinte = empreinteDe(corps)
        const ligne: FilDeLIndex = {
          conversationId: fil.conversationId,
          titre: fil.titre,
          projet,
          derniereActivite,
          nbMessages: fil.messages.length
        }
        if (avant?.empreinte !== empreinte) {
          const complet: FilPartage = { ...fil, enregistreA: iso(maintenant()) }
          await ecrireFichier(
            join(ici, `${resume.id}.json`),
            `${JSON.stringify(complet, null, 2)}\n`
          )
        }
        ecrits.set(resume.id, { cle, empreinte, ligne })
        lignes.push(ligne)
        gardes.add(resume.id)
      }
      // L'index après les fils : il ne nomme jamais un fichier pas encore écrit.
      const quota = r.partager ? lireQuota() : undefined
      const resumes = new Map(selection.map(({ resume }) => [resume.id, resume]))
      const index: Omit<IndexDesFils, 'enregistreA'> = {
        format: FORMAT_DES_FILS,
        poste,
        ...(r.partager ? {} : { coupe: true as const }),
        ...(quota ? { quota } : {}),
        ...(r.partager ? lireReglagesDuPoste() : {}),
        // Le rangement des lots et le modèle de chaque fil sont relus à chaque passage : une ligne
        // gardée telle quelle ne les fige pas.
        fils: lignes.map(({ lot: _lot, modele: _modele, compte: _compte, ...ligne }) => {
          const lot = lireLot(ligne.conversationId)
          return {
            ...ligne,
            ...(lot ? { lot } : {}),
            ...lireReglageDuFil(resumes.get(ligne.conversationId))
          }
        })
      }
      // Chaque relevé date à nouveau le quota : l'heure de sa mesure n'entre dans l'empreinte qu'à
      // l'heure près. Un même chiffre ne réécrit l'index (jusqu'à 200 lignes, sur la GED) qu'une
      // fois l'heure, assez pour rester valable 5 h chez les collègues ; un chiffre changé part aussitôt.
      const empreinteIndex = empreinteDe(
        JSON.stringify(
          quota
            ? {
                ...index,
                quota: { ...quota, mesureA: Math.floor(Date.parse(quota.mesureA) / HEURE_MS) }
              }
            : index
        )
      )
      if (connu?.index !== empreinteIndex) {
        const complet: IndexDesFils = { ...index, enregistreA: iso(maintenant()) }
        await ecrireFichier(
          join(ici, FICHIER_INDEX_DES_FILS),
          `${JSON.stringify(complet, null, 2)}\n`
        )
        connu = { dossier: ici, index: empreinteIndex }
      }
      // Puis les fils sortis de la sélection : l'index ne les nomme déjà plus.
      for (const nom of presents) {
        const id = idDuFichier(nom)
        if (!id || gardes.has(id)) continue
        await rm(join(ici, nom), { force: true })
      }
      for (const id of [...ecrits.keys()]) if (!gardes.has(id)) ecrits.delete(id)
      partages = gardes
      dernier = { a: maintenant(), fils: lignes.length }
      erreur = undefined
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      // Un partage en panne se signale une fois, pas à chaque passage.
      if (message !== erreur) console.warn('[fils] fils non recopiés :', message)
      erreur = message
    }
  }

  function pousser(): void {
    if (arrete || passage || minuteur || !aFaire) return
    const reste = dernierPassage + delaiMs - maintenant()
    if (reste > 0) {
      minuteur = planifier(() => {
        minuteur = null
        pousser()
      }, reste)
      return
    }
    aFaire = false
    dernierPassage = maintenant()
    passage = passer()
      .catch(() => undefined)
      .finally(() => {
        passage = null
        pousser()
      })
  }

  function demander(): void {
    aFaire = true
    pousser()
  }

  function battre(): void {
    battement?.annuler()
    battement = planifier(() => {
      battement = null
      if (arrete) return
      demander()
      battre()
    }, delaiMs)
  }

  return {
    demarrer() {
      if (arrete) return
      demander()
      battre()
    },
    reglageChange: demander,
    partageLeFil: (conversationId) => partages.has(conversationId),
    etat() {
      const r = lireReglage()
      return {
        actif: r?.partager ?? true,
        dossier: dossierDesFils(r),
        ...(dernier ? { dernier } : {}),
        ...(erreur ? { erreur } : {})
      }
    },
    arreter() {
      arrete = true
      minuteur?.annuler()
      minuteur = null
      battement?.annuler()
      battement = null
    },
    async attendre() {
      while (passage) await passage
    }
  }
}

// ———————————————————————————————————————————————————————————————— le lecteur des collègues

export interface LecteurDesFilsCollegues {
  /** L'index des fils de chaque autre poste ; relu au plus toutes les `delaiMs`, un à la fois. */
  lireIndex: () => Promise<{ collegues: FilsDUnCollegue[]; erreur?: string }>
  /** Un fil entier d'un collègue, ou `null` (absent, illisible, piégé, ou ce poste lui-même). */
  lireFil: (compte: unknown, conversationId: unknown) => Promise<FilPartage | null>
}

export function creerLecteurDesFilsCollegues(deps: {
  /** Le dossier du Board et le sous-dossier de CE poste, qu'on ne relit pas ; `null` = aucun. */
  ou: () => { dossier: string; poste: string } | null
  maintenant?: () => number
  delaiMs?: number
}): LecteurDesFilsCollegues {
  const maintenant = deps.maintenant ?? Date.now
  const delaiMs = deps.delaiMs ?? DELAI_ENTRE_LECTURES_MS
  /** Par fichier : sa date et sa taille au dernier passage, et ce qui en a été lu. */
  const cache = new Map<string, { mtimeMs: number; size: number; index: IndexDesFils | null }>()
  /**
   * Par fil de lot d'un collègue (`compte/conversationId`) : ce que son fichier a dit pour une
   * version de sa ligne d'index (date et nombre de messages). Une ligne inchangée ne le rouvre pas.
   */
  const lotsRelus = new Map<string, { version: string; lu: LuDansLeFilDuLot }>()

  /** `undefined` : fichier injoignable cette fois, il sera rouvert au passage suivant. */
  async function lireLeFilDuLot(
    fichier: string,
    conversationId: string,
    chercherLeRangement: boolean
  ): Promise<LuDansLeFilDuLot | undefined> {
    try {
      const s = await stat(fichier)
      if (!s.isFile() || s.size > TAILLE_MAX_D_UN_FIL) return { lot: null }
      const fil = filLisible(await readFile(fichier, 'utf8'))
      if (!fil || fil.conversationId !== conversationId) return { lot: null }
      let lot: LotDuFilPartage | null = null
      // Toutes les demandes : un fil trop long perd ses premiers messages au partage, et chaque
      // relance d'un lot répète sa demande.
      for (const m of chercherLeRangement ? fil.messages : []) {
        const lu = m.role === 'user' ? lotSelonSaDemande(m.texte) : null
        if (lu) {
          lot = lotLu(lu, conversationId) ?? null
          break
        }
      }
      const dernier = fil.messages.at(-1)
      return dernier?.role === 'assistant'
        ? { lot, issue: etatPartageDuLot(issueSelonLaReponse(dernier.texte)) }
        : { lot }
    } catch {
      return undefined
    }
  }

  /**
   * Un Autowin d'avant le champ `lot` (2026-12-10) ne dit pas de quel plan chaque fil est un lot :
   * la phrase que le plan pose dans la demande de chaque lot le dit. Un Autowin d'avant l'état du
   * lot ne dit pas où il en est : sa dernière réponse le dit, lue comme le plan la lirait. Seuls ces
   * fils-là sont ouverts ; un état déposé par son Autowin fait foi.
   */
  async function avecLesLotsRelus(
    dossier: string,
    compte: string,
    fils: FilDeLIndex[],
    instant: number
  ): Promise<FilDeLIndex[]> {
    const sortie: FilDeLIndex[] = []
    for (const f of fils) {
      if (f.lot?.etat || (!f.lot && !TITRE_DE_LOT.test(f.titre))) {
        sortie.push(f)
        continue
      }
      const cle = `${compte}/${f.conversationId}`
      const version = `${f.derniereActivite}|${f.nbMessages}`
      let vu = lotsRelus.get(cle)
      if (vu?.version !== version) {
        const fichier = join(dossier, compte, DOSSIER_DES_FILS, `${f.conversationId}.json`)
        const lu = await lireLeFilDuLot(fichier, f.conversationId, !f.lot)
        if (lu !== undefined) {
          vu = { version, lu }
          lotsRelus.set(cle, vu)
        }
      }
      const lot = f.lot ?? vu?.lu.lot
      if (!lot) {
        sortie.push(f)
        continue
      }
      // Sans réponse : il tourne encore s'il a bougé il y a peu, sinon il s'est arrêté en route.
      const etat =
        vu &&
        (vu.lu.issue ??
          (instant - Date.parse(f.derniereActivite) < LOT_SANS_REPONSE_EN_COURS_MS
            ? 'cours'
            : 'arret'))
      sortie.push({ ...f, lot: etat ? { ...lot, etat } : lot })
    }
    return sortie
  }
  type Resultat = { collegues: FilsDUnCollegue[]; erreur?: string }
  let dernier: { dossier: string; a: number; resultat: Resultat } | null = null
  let enCours: Promise<Resultat> | null = null

  async function relire(dossier: string, moi: string): Promise<Resultat> {
    let entrees
    try {
      entrees = await readdir(dossier, { withFileTypes: true })
    } catch (e) {
      return {
        collegues: [],
        erreur: `Dossier du Board injoignable : ${e instanceof Error ? e.message : String(e)}`
      }
    }
    const comptes = entrees
      .filter((e) => e.isDirectory() && e.name.toLowerCase() !== moi.toLowerCase())
      .flatMap((e) => {
        const compte = compteLisible(e.name)
        return compte ? [compte] : []
      })
      .sort((a, b) => a.localeCompare(b))
      .slice(0, COLLEGUES_MAX)
    const collegues: FilsDUnCollegue[] = []
    for (const compte of comptes) {
      const fichier = join(dossier, compte, DOSSIER_DES_FILS, FICHIER_INDEX_DES_FILS)
      try {
        const s = await stat(fichier)
        if (!s.isFile()) continue
        if (s.size > TAILLE_MAX_DE_L_INDEX) {
          collegues.push({ compte, nom: compte, fils: [], erreur: 'index trop gros' })
          continue
        }
        const vu = cache.get(fichier)
        let index: IndexDesFils | null
        if (vu && vu.mtimeMs === s.mtimeMs && vu.size === s.size) index = vu.index
        else {
          index = indexLisible(await readFile(fichier, 'utf8'))
          cache.set(fichier, { mtimeMs: s.mtimeMs, size: s.size, index })
        }
        if (!index) {
          collegues.push({ compte, nom: compte, fils: [], erreur: 'index illisible' })
          continue
        }
        collegues.push({
          // Le dossier dit d'où vient le fichier ; le compte écrit dedans ne prouve rien.
          compte,
          nom: nomDuCollegue(compte, index.poste.nom),
          enregistreA: index.enregistreA,
          ...(index.coupe ? { coupe: true as const } : {}),
          ...(index.quota ? { quota: index.quota } : {}),
          ...(index.modeleParDefaut ? { modeleParDefaut: index.modeleParDefaut } : {}),
          ...(index.comptes ? { comptes: index.comptes } : {}),
          ...(index.fournisseurs ? { fournisseurs: index.fournisseurs } : {}),
          fils: await avecLesLotsRelus(dossier, compte, index.fils, maintenant())
        })
      } catch (e) {
        // Pas de fils\index.json dans ce sous-dossier : ce poste ne partage pas de fils.
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') continue
        collegues.push({
          compte,
          nom: compte,
          fils: [],
          erreur: e instanceof Error ? e.message : String(e)
        })
      }
    }
    return { collegues }
  }

  return {
    lireIndex() {
      const ici = deps.ou()
      if (!ici) return Promise.resolve({ collegues: [] })
      const { dossier, poste } = ici
      if (dernier && dernier.dossier === dossier && maintenant() - dernier.a < delaiMs)
        return Promise.resolve(dernier.resultat)
      if (enCours) return enCours
      enCours = relire(dossier, poste)
        .then((resultat) => {
          dernier = { dossier, a: maintenant(), resultat }
          return resultat
        })
        .finally(() => {
          enCours = null
        })
      return enCours
    },
    async lireFil(compteBrut, idBrut) {
      const ici = deps.ou()
      // Le compte et l'id viennent de la vue : validés sur leur forme, aucun `..` ni chemin absolu.
      const compte = compteLisible(compteBrut)
      const conversationId = identifiantLisible(idBrut)
      if (!ici || !compte || !conversationId) return null
      if (compte.toLowerCase() === ici.poste.toLowerCase()) return null
      const fichier = join(ici.dossier, compte, DOSSIER_DES_FILS, `${conversationId}.json`)
      try {
        const s = await stat(fichier)
        if (!s.isFile() || s.size > TAILLE_MAX_D_UN_FIL) return null
        const fil = filLisible(await readFile(fichier, 'utf8'))
        // Un fichier qui se dit un autre fil n'est pas celui demandé.
        if (!fil || fil.conversationId !== conversationId) return null
        return { ...fil, poste: { compte, nom: nomDuCollegue(compte, fil.poste.nom) } }
      } catch {
        return null
      }
    }
  }
}

// ———————————————————————————————————————————————————————————————— « Importer chez moi »

/** Ce que `importerTranscript` du magasin attend pour créer le fil copié dans MA liste. */
export interface CopieDUnFilDeCollegue {
  title: string
  provider: string
  projectPath?: string
  messages: { role: 'user' | 'assistant'; content: string; ts: number }[]
}

/**
 * « IMPORTER CHEZ MOI » (menu ⋮ du fil d'un collègue, 2026-12-11 : « il copie son fil dans ma liste
 * pour que je le continue »). Son fil, tel qu'il est partagé (texte seul, les 200 derniers messages),
 * devient un fil de MA liste, sous le modèle IA `provider` d'un fil neuf : mon agent reçoit ces messages en historique à mon
 * premier envoi. Son dossier est cherché ICI (`dossierIci` : même chemin, ou un projet connu du même
 * nom) ; absent, il garde le sien, signalé comme tout dossier absent. Une catégorie reste une
 * catégorie : le magasin range un libellé sans en faire un chemin (`rangerDansDossier`).
 */
export async function copierUnFilDeCollegue(
  deps: {
    lecteur: Pick<LecteurDesFilsCollegues, 'lireFil'>
    dossierIci: (chemin: string) => string | undefined
    importer: (copie: CopieDUnFilDeCollegue) => { id: string; title: string }
  },
  compte: unknown,
  conversationId: unknown,
  provider: string
): Promise<ResultatCopieDUnFil> {
  // Le lecteur revalide le compte et l'id, et refuse ce poste lui-même.
  const fil = await deps.lecteur.lireFil(compte, conversationId)
  if (!fil) return { ok: false, raison: 'son fil est introuvable sur le partage.' }
  const messages = fil.messages.flatMap((m) => {
    const ts = Date.parse(m.date)
    return Number.isFinite(ts) ? [{ role: m.role, content: m.texte, ts }] : []
  })
  if (!messages.length) return { ok: false, raison: 'son fil n’a aucun message partagé.' }
  const cle = fil.projet.cle.trim()
  const projectPath = estCheminDeDossier(cle) ? (deps.dossierIci(cle) ?? cle) : cle
  const cree = deps.importer({
    title: fil.titre,
    provider,
    ...(projectPath ? { projectPath } : {}),
    messages
  })
  return { ok: true, id: cree.id, titre: cree.title, messages: messages.length }
}
