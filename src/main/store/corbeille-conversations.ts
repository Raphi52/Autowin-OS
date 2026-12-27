/**
 * LA CORBEILLE DES CONVERSATIONS : un fil supprimé reste restaurable 30 jours.
 *
 * Un fichier par fil, dans un dossier à part : pour tout le reste de l'app, le fil a disparu. Un
 * marqueur dans le fil aurait obligé chaque lecteur (liste, recherche, plans, réveils) à le filtrer.
 *
 * Deux règles tiennent la sûreté :
 * - ORDRE. Supprimer : la copie d'abord, le retrait du magasin ensuite. Restaurer : le fil écrit
 *   durablement d'abord, la copie retirée ensuite. Un arrêt entre les deux laisse un fil en double,
 *   jamais zéro.
 * - LE FIL DE LA LISTE GAGNE. Présent des deux côtés, il n'est pas écrasé, et effacer sa copie ne
 *   touche pas à ses fichiers (images, journaux), qu'il utilise encore.
 */
import { readFileSync, statSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isRecord } from '../../shared/is-record'
import {
  JOURS_DE_CORBEILLE,
  type ContenuDeLaCorbeille,
  type FilEnCorbeille,
  type IssueMiseEnCorbeille,
  type IssueRestauration
} from '../../shared/corbeille-conversations'
import { ConversationStore, LOT_SUPPRESSION_MAX, type Conversation } from './conversations'
import {
  attendreEcrituresConversations,
  conversationPourLeDisque,
  conversationsPath,
  ID_ARCHIVABLE,
  isConversation,
  oublierArchiveDuDisque,
  restaurerContenus
} from './conversations-disk'

const JOUR_MS = 24 * 60 * 60 * 1000
const DUREE_MS = JOURS_DE_CORBEILLE * JOUR_MS
const SCHEMA = 'autowin.conversation-corbeille/v1'
/** Un fil qui change sans arrêt pendant sa copie : au-delà, on renonce plutôt que d'en perdre la fin. */
const ESSAIS_DE_COPIE = 5

interface FilJete {
  supprimeLe: number | undefined
  conversation: Conversation
}

export interface OptionsDeCorbeille {
  store: ConversationStore
  /** Efface pour de bon les fichiers du fil : images, traces, journaux, activité, fiches. */
  effacerFichiers: (id: string) => Promise<void> | void
  path?: string
  maintenant?: () => number
}

export function dossierDeCorbeille(path = conversationsPath()): string {
  return `${path}.corbeille`
}

function dateValide(valeur: unknown): number | undefined {
  return typeof valeur === 'number' && Number.isFinite(valeur) && valeur > 0 ? valeur : undefined
}

function lireFichier(texte: string, id: string): FilJete | undefined {
  try {
    const data: unknown = JSON.parse(texte)
    if (!isRecord(data) || data.schema !== SCHEMA) return undefined
    const { conversation } = data
    if (!isConversation(conversation) || conversation.id !== id) return undefined
    return {
      supprimeLe: dateValide(data.supprimeLe),
      conversation: restaurerContenus(conversation)
    }
  } catch {
    return undefined
  }
}

const absent = (erreur: unknown): boolean => (erreur as NodeJS.ErrnoException)?.code === 'ENOENT'

export class CorbeilleDesConversations {
  private readonly store: ConversationStore
  private readonly effacerFichiers: OptionsDeCorbeille['effacerFichiers']
  private readonly path: string
  private readonly maintenant: () => number
  /** Un geste à la fois : un double clic ou une purge ne croise jamais une restauration. */
  private file: Promise<unknown> = Promise.resolve()
  /** Ce que la liste montre d'un fichier inchangé, pour ne pas relire un gros fil à chaque ouverture. */
  private readonly resumes = new Map<
    string,
    { marque: string; fil: Omit<FilEnCorbeille, 'joursRestants'> | undefined }
  >()
  /** Les derniers fils relus par `lire`, valables tant que leur fichier n'a pas changé. */
  private readonly relus = new Map<string, { marque: string; fil: Conversation | undefined }>()

  constructor(options: OptionsDeCorbeille) {
    this.store = options.store
    this.effacerFichiers = options.effacerFichiers
    this.path = options.path ?? conversationsPath()
    this.maintenant = options.maintenant ?? Date.now
  }

  private enFile<T>(geste: () => Promise<T>): Promise<T> {
    const suite = this.file.then(geste)
    this.file = suite.catch(() => undefined)
    return suite
  }

  private chemin(id: string): string {
    return join(dossierDeCorbeille(this.path), `${id}.json`)
  }

  /** Met un fil en corbeille. `false` : fil inconnu. Lève si la copie échoue : le fil reste. */
  jeter(id: string): Promise<boolean> {
    return this.enFile(() => this.jeterUn(id))
  }

  /** Le lot entier est refusé au-delà du plafond. Un fil qui échoue n'arrête pas les autres. */
  async jeterLot(ids: readonly string[]): Promise<IssueMiseEnCorbeille> {
    if (ids.length > LOT_SUPPRESSION_MAX) {
      throw new Error(`lot de suppression trop grand : ${ids.length} > ${LOT_SUPPRESSION_MAX}`)
    }
    return this.enFile(async () => {
      const issue: IssueMiseEnCorbeille = { removed: [], echecs: [] }
      for (const id of new Set(ids)) {
        try {
          if (await this.jeterUn(id)) issue.removed.push(id)
        } catch (erreur) {
          issue.echecs.push({
            id,
            raison: erreur instanceof Error ? erreur.message : String(erreur)
          })
        }
      }
      return issue
    })
  }

  private async jeterUn(id: string): Promise<boolean> {
    if (!this.store.get(id)) {
      if (!this.store.connait(id)) return false
      throw new Error(`l'historique de ${id} est illisible : rien n'a été supprimé`)
    }
    if (!ID_ARCHIVABLE.test(id)) throw new Error(`identifiant impossible à ranger : ${id}`)
    const cible = this.chemin(id)
    const provisoire = `${cible}.tmp`
    await mkdir(dossierDeCorbeille(this.path), { recursive: true })
    for (let essai = 0; essai < ESSAIS_DE_COPIE; essai += 1) {
      const fil = this.store.get(id)
      if (!fil) return false
      const revision = this.store.revision(id)
      const corps = JSON.stringify({
        schema: SCHEMA,
        supprimeLe: this.maintenant(),
        conversation: conversationPourLeDisque(fil)
      })
      try {
        await writeFile(provisoire, corps, 'utf8')
        await rename(provisoire, cible)
      } catch (erreur) {
        await rm(provisoire, { force: true }).catch(() => undefined)
        throw erreur
      }
      // Rien n'attend entre ce contrôle et le retrait : la copie porte bien le dernier état du fil.
      if (this.store.revision(id) === revision) return this.store.remove(id)
    }
    await rm(cible, { force: true }).catch(() => undefined)
    throw new Error(`${id} change encore : réessaie une fois son travail arrêté`)
  }

  restaurer(id: string): Promise<IssueRestauration> {
    return this.enFile(async (): Promise<IssueRestauration> => {
      const texte = await this.lireTexte(id)
      if (texte === undefined) return { ok: false, raison: 'absent' }
      await this.store.archivesChargees
      if (this.store.connait(id)) return { ok: false, raison: 'deja-present' }
      const jete = lireFichier(texte, id)
      if (!jete) return { ok: false, raison: 'illisible' }
      // La même remise au propre qu'au démarrage : une réponse coupée par la suppression est close.
      const propre = new ConversationStore()
      propre.hydrate([jete.conversation])
      const fil = propre.get(id)
      if (!fil) return { ok: false, raison: 'illisible' }
      // Une vieille archive, ou sa marque « supprimé », effacerait le fil au démarrage suivant.
      await oublierArchiveDuDisque(this.path, id)
      this.store.reinserer(fil)
      await attendreEcrituresConversations()
      // Écriture encore en attente (disque refusé) : la copie reste tant que le fil n'est pas sauvé.
      if (!this.store.ecritureEnAttente?.(id)) {
        await rm(this.chemin(id), { force: true }).catch((erreur: unknown) =>
          console.warn(`[corbeille] copie de ${id} non retirée`, erreur)
        )
      }
      return { ok: true }
    })
  }

  /** Efface pour de bon. `false` : rien de ce nom dans la corbeille. */
  effacer(id: string): Promise<boolean> {
    return this.enFile(() => this.effacerUn(id))
  }

  private async effacerUn(id: string): Promise<boolean> {
    if (!(await this.existe(id))) return false
    await this.store.archivesChargees
    // Les fichiers d'abord : si l'un résiste, la copie reste et la prochaine purge réessaie.
    if (!this.store.connait(id)) await this.effacerFichiers(id)
    await rm(this.chemin(id), { force: true })
    return true
  }

  async lister(): Promise<ContenuDeLaCorbeille> {
    const maintenant = this.maintenant()
    const contenu: ContenuDeLaCorbeille = { fils: [], illisibles: [] }
    for (const id of await this.ids()) {
      const fil = await this.resume(id)
      if (fil === 'parti') continue
      if (!fil) {
        contenu.illisibles.push(`${id}.json`)
        continue
      }
      const reste =
        fil.supprimeLe === undefined
          ? undefined
          : Math.ceil((fil.supprimeLe + DUREE_MS - maintenant) / JOUR_MS)
      contenu.fils.push({
        ...fil,
        ...(reste === undefined
          ? {}
          : { joursRestants: Math.min(JOURS_DE_CORBEILLE, Math.max(0, reste)) })
      })
    }
    contenu.fils.sort((a, b) => (b.supprimeLe ?? 0) - (a.supprimeLe ?? 0))
    return contenu
  }

  /** Efface pour de bon ce qui a plus de 30 jours. Rend les ids partis. */
  async purger(): Promise<string[]> {
    const partis: string[] = []
    for (const id of await this.ids()) {
      await this.enFile(async () => {
        // Relu DANS la file : un fil restauré puis supprimé à nouveau repart pour 30 jours.
        const fil = await this.resume(id)
        if (fil === 'parti' || fil?.supprimeLe === undefined) return
        if (this.maintenant() - fil.supprimeLe <= DUREE_MS) return
        if (await this.effacerUn(id)) partis.push(id)
      }).catch((erreur: unknown) => console.warn(`[corbeille] ${id} non effacé`, erreur))
    }
    return partis
  }

  programmerPurge(apresMs: number, intervalleMs: number): void {
    const lancer = (): void => {
      void this.purger().then(
        (partis) => {
          if (partis.length) console.log(`[corbeille] ${partis.length} conversation(s) effacée(s)`)
        },
        (erreur: unknown) => console.warn('[corbeille] purge en échec', erreur)
      )
    }
    setTimeout(() => {
      lancer()
      setInterval(lancer, intervalleMs).unref?.()
    }, apresMs).unref?.()
  }

  private async ids(): Promise<string[]> {
    try {
      return (await readdir(dossierDeCorbeille(this.path)))
        .filter((nom) => nom.endsWith('.json'))
        .map((nom) => nom.slice(0, -'.json'.length))
        .filter((id) => ID_ARCHIVABLE.test(id))
    } catch (erreur) {
      if (absent(erreur)) return []
      throw erreur
    }
  }

  private async existe(id: string): Promise<boolean> {
    if (!ID_ARCHIVABLE.test(id)) return false
    try {
      return (await stat(this.chemin(id))).isFile()
    } catch (erreur) {
      if (absent(erreur)) return false
      throw erreur
    }
  }

  /**
   * Le fil jeté, sans le restaurer : l'accord d'envoi d'un lot se lit dans son fil chef, même supprimé.
   * Synchrone, car cet accord est relu juste avant chaque envoi. `undefined` : absent, illisible, ou
   * encore connu du magasin, dont la version gagne.
   */
  lire(id: string): Conversation | undefined {
    if (!ID_ARCHIVABLE.test(id) || this.store.connait(id)) return undefined
    try {
      const { mtimeMs, size } = statSync(this.chemin(id))
      const marque = `${mtimeMs}:${size}`
      const connu = this.relus.get(id)
      if (connu?.marque === marque) return connu.fil
      const fil = lireFichier(readFileSync(this.chemin(id), 'utf8'), id)?.conversation
      this.relus.set(id, { marque, fil })
      return fil
    } catch {
      this.relus.delete(id)
      return undefined
    }
  }

  private async lireTexte(id: string): Promise<string | undefined> {
    if (!ID_ARCHIVABLE.test(id)) return undefined
    try {
      return await readFile(this.chemin(id), 'utf8')
    } catch (erreur) {
      if (absent(erreur)) return undefined
      throw erreur
    }
  }

  /** `undefined` : fichier illisible. `'parti'` : retiré entre la liste et la lecture. */
  private async resume(
    id: string
  ): Promise<Omit<FilEnCorbeille, 'joursRestants'> | 'parti' | undefined> {
    try {
      const { mtimeMs, size } = await stat(this.chemin(id))
      const marque = `${mtimeMs}:${size}`
      const connu = this.resumes.get(id)
      if (connu?.marque === marque) return connu.fil
      const jete = lireFichier(await readFile(this.chemin(id), 'utf8'), id)
      const fil = jete && {
        id,
        titre: jete.conversation.title,
        messages: jete.conversation.messages.length,
        ...(jete.supprimeLe === undefined ? {} : { supprimeLe: jete.supprimeLe })
      }
      this.resumes.set(id, { marque, fil })
      return fil
    } catch (erreur) {
      if (absent(erreur)) {
        this.resumes.delete(id)
        return 'parti'
      }
      return undefined
    }
  }
}
