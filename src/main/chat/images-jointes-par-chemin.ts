/**
 * LES IMAGES QU'UN `chat_send` JOINT À SON MESSAGE, LUES SUR LE DISQUE (2026-12-16, conv-2626).
 *
 * Une autre application du poste photographie sa fenêtre et envoie la question de son utilisateur par
 * `scripts/autowin-client.mjs`. Seul du texte passait : la capture n'était qu'un chemin écrit dans le
 * message. Le fil ne la montrait pas, la ligne « compréhension » ne la voyait pas, et l'agent IA
 * devait penser à ouvrir le fichier.
 *
 * L'argument est un CHEMIN, pas l'image : les arguments des commandes sont tracés, et une capture en
 * base64 y pèserait des centaines de Ko. La pièce rendue a la forme de celles du champ de saisie : le
 * tour l'enregistre, l'affiche et la remet au modèle par le même passage qu'une image collée.
 *
 * Seules de vraies images passent (extension ET premiers octets) : un chemin reçu dans un message ne
 * doit pas servir à faire lire n'importe quel fichier du poste.
 */
import { readFileSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute } from 'node:path'
import { guardAttachments, type GuardedAttachment } from '../ipc/ipc-guards'

/** Même plafond que `guardAttachments` : vérifié AVANT de lire le fichier en mémoire. */
const TAILLE_MAX = 10 * 1024 * 1024

const FORMATS: ReadonlyArray<{
  extensions: readonly string[]
  mimeType: string
  reconnait: (octets: Buffer) => boolean
}> = [
  {
    extensions: ['.png'],
    mimeType: 'image/png',
    reconnait: (o) => o.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  },
  {
    extensions: ['.jpg', '.jpeg'],
    mimeType: 'image/jpeg',
    reconnait: (o) => o.subarray(0, 3).toString('hex') === 'ffd8ff'
  },
  {
    extensions: ['.webp'],
    mimeType: 'image/webp',
    reconnait: (o) =>
      o.subarray(0, 4).toString('latin1') === 'RIFF' &&
      o.subarray(8, 12).toString('latin1') === 'WEBP'
  }
]

/** `valeur` : un chemin absolu par ligne. Absente ou vide : aucune image. Un chemin refusé lève. */
export function imagesJointesParChemin(valeur: unknown): GuardedAttachment[] {
  if (valeur === undefined || valeur === null) return []
  if (typeof valeur !== 'string')
    throw new Error('chat_send : `images` attend du texte, un chemin absolu par ligne.')
  const chemins = valeur
    .split(/\r?\n/)
    .map((ligne) => ligne.trim())
    .filter(Boolean)
  return guardAttachments(chemins.map(lireImage))
}

function lireImage(chemin: string): GuardedAttachment {
  const refus = (raison: string): Error =>
    new Error(`chat_send : image « ${chemin} » refusée — ${raison}. Rien n'a été envoyé.`)
  if (!isAbsolute(chemin)) throw refus('le chemin doit être absolu')
  const format = FORMATS.find((f) => f.extensions.includes(extname(chemin).toLowerCase()))
  if (!format) throw refus('format attendu : png, jpg ou webp')
  let taille: number
  let octets: Buffer | undefined
  try {
    taille = statSync(chemin).size
    if (taille <= TAILLE_MAX) octets = readFileSync(chemin)
  } catch {
    throw refus('fichier introuvable ou illisible')
  }
  if (!octets) throw refus('plus de 10 Mo')
  if (!format.reconnait(octets)) throw refus('le contenu n’est pas celui d’une image de ce format')
  return {
    name: basename(chemin),
    mimeType: format.mimeType,
    size: octets.length,
    kind: 'image',
    content: octets.toString('base64')
  }
}
