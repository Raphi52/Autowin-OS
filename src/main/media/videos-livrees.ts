import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ChatArtifact } from '../../shared/artifacts'
import { artifactKindFor, normalizeProviderArtifacts } from '../providers/artifacts'
import { MAX_ARTIFACT_PREVIEW_BYTES } from '../store/chat-artifact-store'
import { preparerVideoAMontrer, type VideoAMontrer } from '../commands/show-video-command'

/**
 * LA VIDÉO LIVRÉE PENDANT LE TOUR ARRIVE DANS LE LECTEUR DU FIL (2026-10-11).
 *
 * Cause : une carte du fil naît d'un bloc image d'un outil natif (`claude.ts`) — une image LUE
 * arrive donc seule — ou de `show_video`, que l'agent doit PENSER à appeler. Constat
 * (~22:10) : l'agent rend une pub par ffmpeg, écrit son chemin, et l'utilisateur doit réclamer
 * « tu dois me la montrer dans un lecteur ». Le tour lui-même sait la montrer : la réponse NOMME
 * le fichier, et le disque dit s'il vient d'être écrit.
 *
 * Pertinent = cité dans la réponse ET modifié depuis le début du tour. Une vidéo ancienne
 * simplement nommée (« la v1 est restée à côté ») ne déclenche rien. Le chemin d'une commande
 * `<cmd>` n'est pas lu : `show_video` en fait déjà sa carte. Même filtre que `show_video`
 * (taille, ffprobe), avec le dossier des livraisons en plus pour les vidéos neuves.
 */

/** Au-delà, une réponse qui énumère des rendus noierait le fil sous les lecteurs. */
export const MAX_VIDEOS_AUTO_PAR_REPONSE = 3

// Quatre aperçus de 16 Mo au plus tiennent dans les 64 Mo autorisés par conversation.
const MAX_IMAGES_AUTO_PAR_REPONSE = 4

/** Tolérance d'horloge entre le début du tour et la date d'écriture du fichier. */
const TOLERANCE_MS = 2_000

/** Clé d'identité d'un fichier : chemin résolu, insensible à la casse sous Windows. */
export function cleDeVideo(chemin: string): string {
  const absolu = resolve(chemin)
  return process.platform === 'win32' ? absolu.toLowerCase() : absolu
}

function dansDossier(dossier: string, chemin: string): boolean {
  const rel = relative(dossier, chemin)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep) && !rel.includes(':')
}

/**
 * Les images et films finaux sont déposés dans Documents/Autowin. Ni le modèle ni le lien ne
 * choisissent cette racine et une jonction ne doit pas permettre d'en sortir.
 */
async function dossierDeLivraison(chemin: string): Promise<string | undefined> {
  const { app } = await import('electron')
  const documents = app?.getPath('documents')
  if (!documents) return
  const dossier = join(documents, 'Autowin')
  if (!dansDossier(dossier, chemin)) return
  const [base, cible] = await Promise.all([realpath(documents), realpath(chemin)])
  if (cleDeVideo(cible) !== cleDeVideo(join(base, relative(documents, chemin)))) return
  return dossier
}

/** Les photos livrées restent visibles dans le fil, les captures de travail restent repliées. */
export async function imagesLivreesDuTour(
  texte: string,
  debutDuTourMs: number
): Promise<ChatArtifact[]> {
  const cartes: ChatArtifact[] = []
  const vues = new Set<string>()
  const parle = texte.replace(/<cmd>[\s\S]*?<\/cmd>/g, ' ')
  // Conserver les espaces d'un lien Markdown ou d'un chemin entre accents graves.
  const chemins = /\]\(([^)\r\n]+)\)|`([^`\r\n]+)`/g
  for (const [, lien, code] of parle.matchAll(chemins)) {
    if (cartes.length >= MAX_IMAGES_AUTO_PAR_REPONSE) break
    const chemin = (lien ?? code).replace(/%20/gi, ' ')
    if (!isAbsolute(chemin) || artifactKindFor(chemin) !== 'image') continue
    const absolu = resolve(chemin)
    const cle = cleDeVideo(absolu)
    if (vues.has(cle)) continue
    vues.add(cle)
    try {
      const dossier = await dossierDeLivraison(absolu)
      if (!dossier) continue
      const fichier = await stat(absolu)
      if (
        !fichier.isFile() ||
        fichier.mtimeMs < debutDuTourMs - TOLERANCE_MS ||
        !fichier.size ||
        fichier.size > MAX_ARTIFACT_PREVIEW_BYTES
      )
        continue
      const [carte] = normalizeProviderArtifacts([{ path: absolu, tool: 'Documents/Autowin' }], {
        provider: 'autowin',
        workspaceRoot: dossier
      })
      if (carte) cartes.push({ ...carte, openInChat: true })
    } catch (erreur) {
      if ((erreur as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn('[images-livrees] aperçu impossible pour', absolu, erreur)
    }
  }
  return cartes
}

/** Chemins de vidéo (.mp4, .webm, .mov…) cités dans le texte parlé, dans l'ordre, sans doublon. */
export function cheminsVideoCites(texte: string): string[] {
  const parle = texte.replace(/<cmd>[\s\S]*?<\/cmd>/g, ' ').replace(/\\\\/g, '\\')
  const vus = new Set<string>()
  const chemins: string[] = []
  for (const brut of parle.split(/[\s`'"*<>|()[\]{},;]+/)) {
    let jeton = brut.replace(/^[.:!?]+(?=[^\\/.])/, '').replace(/[.:!?]+$/, '')
    // Chemin de shell Git Bash (/d/Autowin/…) : même fichier que D:/Autowin/….
    if (process.platform === 'win32')
      jeton = jeton.replace(/^\/([a-zA-Z])\//, (_, lettre: string) => `${lettre.toUpperCase()}:/`)
    if (!jeton || artifactKindFor(basename(jeton)) !== 'video') continue
    if (vus.has(jeton)) continue
    vus.add(jeton)
    chemins.push(jeton)
  }
  return chemins
}

/**
 * Cartes des vidéos citées par `texte` et écrites depuis `debutDuTourMs`. `dejaMontrees` est lu ET
 * complété : une vidéo montrée ici (ou par `show_video` plus tôt dans le tour) ne revient pas.
 */
export async function videosLivreesDuTour(
  texte: string,
  dossierDuTour: string,
  debutDuTourMs: number,
  dejaMontrees: Set<string>,
  preparer: (
    args: Record<string, unknown>,
    dossier: string
  ) => Promise<VideoAMontrer> = preparerVideoAMontrer
): Promise<ChatArtifact[]> {
  const racine = dossierDuTour.trim()
  if (!racine || !texte) return []
  const versAbsolu = (chemin: string): string =>
    isAbsolute(chemin) ? resolve(chemin) : resolve(racine, chemin)
  // La même réponse peut citer le fichier ET appeler `show_video` dessus : la commande s'exécute
  // APRÈS cette lecture et fait sa propre carte — en faire une ici donnerait deux lecteurs.
  const confieesAShowVideo = new Set<string>()
  for (const [, corps] of texte.matchAll(/<cmd>([\s\S]*?)<\/cmd>/g)) {
    try {
      const commande = JSON.parse(corps) as { name?: unknown; args?: { path?: unknown } }
      if (commande.name === 'show_video' && typeof commande.args?.path === 'string')
        confieesAShowVideo.add(cleDeVideo(versAbsolu(commande.args.path.trim())))
    } catch {
      // Bloc illisible : le pilote le signale lui-même ; il ne réserve aucune vidéo.
    }
  }
  const cartes: ChatArtifact[] = []
  for (const cite of cheminsVideoCites(texte)) {
    if (cartes.length >= MAX_VIDEOS_AUTO_PAR_REPONSE) break
    const absolu = versAbsolu(cite)
    const cle = cleDeVideo(absolu)
    if (dejaMontrees.has(cle) || confieesAShowVideo.has(cle)) continue
    let dossier = racine
    try {
      if (!dansDossier(racine, absolu)) {
        if (!isAbsolute(cite)) continue
        const livraison = await dossierDeLivraison(absolu)
        if (!livraison) continue
        dossier = livraison
      }
      const fichier = await stat(absolu)
      if (!fichier.isFile() || fichier.mtimeMs < debutDuTourMs - TOLERANCE_MS) continue
    } catch (erreur) {
      // Une citation n'implique pas que le fichier existe. Conserver les autres échecs au journal.
      if ((erreur as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn('[videos-livrees] vérification impossible pour', absolu, erreur)
      continue
    }
    let video: VideoAMontrer
    try {
      video = await preparer({ path: absolu }, dossier)
    } catch (erreur) {
      // Montrer est un SUPPLÉMENT au tour, déjà payé : son échec reste visible au journal, il ne
      // fait pas tomber la réponse. La vidéo suivante est quand même examinée.
      console.warn('[videos-livrees] carte impossible pour', absolu, erreur)
      continue
    }
    if (!video.ok) continue
    dejaMontrees.add(cle)
    cartes.push(video.artifact)
  }
  return cartes
}
