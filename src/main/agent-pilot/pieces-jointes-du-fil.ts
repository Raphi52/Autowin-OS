// Pièces jointes reprises du fil : binaire lisible, ou repli sur la miniature, et celles qui partent
// avec le fil entier. Les premières sont sorties telles quelles de agent-pilot.ts (lot 1).
import type { Message } from '../providers/types'

type Pieces = NonNullable<Message['attachments']>
type PieceJointeDuFil = Pieces[number] & { thumbnail?: string }

/** Le binaire est-il REELLEMENT la ? Un `content` vide produirait un fichier vide chez le provider. */
export function aPieceJointeLisible(piece: PieceJointeDuFil | undefined): boolean {
  return typeof piece?.content === 'string' && piece.content.length > 0
}

/**
 * Repli sur la MINIATURE persistee quand l'original n'a pas survecu a la relecture du fil.
 *
 * Le fil ne persiste que `AttachmentMeta` : nom, type, taille, miniature. Rouvrir une conversation
 * perd donc le binaire d'origine. La miniature, elle, est une vraie image (data URL) : degradee mais
 * LISIBLE. Le nom porte la mention pour que le modele ne prenne jamais la reduction pour la source.
 */
export function replierSurLaMiniature(
  piece: PieceJointeDuFil | undefined
): PieceJointeDuFil | undefined {
  const thumbnail = piece?.thumbnail
  if (!piece || typeof thumbnail !== 'string' || !thumbnail.startsWith('data:image/'))
    return undefined
  const virgule = thumbnail.indexOf(',')
  const mimeType = thumbnail.slice(5, thumbnail.indexOf(';')) || 'image/png'
  const content = virgule >= 0 ? thumbnail.slice(virgule + 1) : ''
  if (!content) return undefined
  return {
    ...piece,
    // Coupé d'abord : avec la mention, un nom très long passerait la limite des pièces jointes et ferait
    // échouer tout le tour.
    name: `${piece.name.slice(0, 200)} (miniature — original non conserve)`,
    mimeType,
    kind: 'image',
    size: content.length,
    content
  }
}

const MAX_PIECES_JOINTES_DU_FIL = 8

/** Dit au modèle qu'une pièce ne vient pas du message courant. */
const JOINTE_AVANT = ' (jointe a un message precedent)'

/** Au plus tant d'images remises au petit modèle de la compréhension : chacune se paie en lecture. */
const MAX_IMAGES_DE_LA_DEMANDE = 4

/**
 * LES IMAGES DE LA DEMANDE COURANTE, pour le petit modèle qui écrit la ligne compréhension.
 *
 * « vire ces blocs aussi alors », avec une capture des panneaux Scouts, Frame et Judges : la ligne a
 * dit « Retirer le bloc Sous-agents », le seul objet que le texte du fil nommait. « ces blocs »
 * n'était désigné que par l'image, et l'image n'atteignait pas ce modèle.
 *
 * Les messages qui FONT la demande seulement, dans l'ordre donné, le plus important d'abord : la
 * demande, puis les messages restés sans réponse parce que leur tour a été coupé
 * (`messagesRestesSansReponse`). Une image d'un message auquel l'agent a répondu a déjà eu sa ligne,
 * et la remettre ferait lire au petit modèle un écran que la demande ne vise plus. Les images
 * seules : un fichier texte ou binaire ne désigne pas un élément affiché, et chaque pièce se paie
 * en lecture. La même capture renvoyée deux fois n'est lue qu'une fois.
 */
export function imagesDesMessages(messages: Message[]): NonNullable<Message['attachments']> {
  const vues = new Set<string>()
  const images: NonNullable<Message['attachments']> = []
  for (const message of messages)
    for (const brute of message.attachments ?? []) {
      if (brute.kind !== 'image') continue
      const lisible = aPieceJointeLisible(brute) ? brute : replierSurLaMiniature(brute)
      if (!lisible) continue
      const cle = `${brute.name}|${lisible.content}`
      if (vues.has(cle)) continue
      vues.add(cle)
      images.push(lisible)
      if (images.length >= MAX_IMAGES_DE_LA_DEMANDE) return images
    }
  return images
}

// Sortie de AgentPilot.chat(), où elle était calculée en place (lot 2).
/**
 * LES PIECES JOINTES DE TOUT LE FIL, PAS SEULEMENT DU DERNIER MESSAGE.
 *
 * Avant : `history.at(-1)?.attachments`. Une image jointe a un tour ANTERIEUR n'atteignait
 * jamais le modele — vecu par l'utilisateur le 2026-08-27 : il joint une image, en reparle au
 * tour suivant, et l'orchestrateur repond qu'aucune image ne lui est parvenue. Elle etait bien
 * stockee, affichee, et remise dans `history` par `index.ts` ; elle mourait ici.
 *
 * Le plus RECENT d'abord, puis on borne : les gardes IPC plafonnent a 8 pieces jointes, et la
 * question du tour porte presque toujours sur la derniere image. Sacrifier la plus ancienne est
 * une perte bornee et lisible ; jeter la courante serait reconduire le defaut.
 *
 * Dedoublonnage par (nom, contenu) : un fil ou l'utilisateur renvoie la meme capture deux fois
 * ne doit pas payer deux fois le meme binaire, ni consommer deux places sur les 8.
 */
export function piecesJointesDuFil(history: Message[]): NonNullable<Message['attachments']> {
  const vues = new Set<string>()
  const retenues: NonNullable<Message['attachments']> = []
  for (let index = history.length - 1; index >= 0; index--) {
    for (const brute of history[index]?.attachments ?? []) {
      /*
       * UNE PIECE JOINTE SANS BINAIRE N'EST PAS UNE PIECE JOINTE.
       *
       * Le fil PERSISTE `AttachmentMeta` (nom, type, taille, miniature) — le contenu original
       * n'y est PAS. Un fil rehydrate apres relecture rend donc des pieces jointes sans
       * `content` ; les envoyer telles quelles ferait ecrire un fichier vide au provider
       * (`materializeClaudeAttachments` fait `Buffer.from(content, 'base64')`). On les
       * remplace par leur MINIATURE quand elle existe -- degradee, mais lisible et NOMMEE
       * comme telle, jamais presentee comme l'original.
       */
      const lisible = aPieceJointeLisible(brute) ? brute : replierSurLaMiniature(brute)
      if (!lisible) continue
      /*
       * DIRE D'OU ELLE VIENT, sinon elle passe pour une piece jointe du message COURANT.
       *
       * Mesure du 2026-08-27 : le binaire arrivait bien au tour 2 (trace de prompt : chemin
       * present), et le modele repondait pourtant « AUCUNE IMAGE ». Sur une session reprise, le
       * fil textuel n'est pas renvoye — rien ne reliait donc le fichier remis au message
       * precedent, et l'entete du provider l'annonce comme « fournie par l'utilisateur »,
       * comprendre : maintenant. Le nom porte desormais la provenance.
       */
      const piece =
        index === history.length - 1
          ? lisible
          : {
              ...lisible,
              name: `${lisible.name}${JOINTE_AVANT}`,
              // Le provider range les pieces par CE champ, pas par le nom (tour 1bf1ae63).
              provenance: 'message-precedent' as const
            }
      // Cle calculee sur la piece AVANT renommage : sinon la meme image, jointe au message
      // courant ET a un message passe, produit deux cles et part deux fois (attrape par le test).
      const cle = `${lisible.name}|${lisible.content}`
      if (vues.has(cle)) continue
      vues.add(cle)
      retenues.push(piece)
      if (retenues.length >= MAX_PIECES_JOINTES_DU_FIL) return retenues
    }
  }
  return retenues
}

/** Garde la première de chaque pièce : même nom et même contenu, quelle que soit sa provenance. */
function sansDoublon(pieces: Pieces): Pieces {
  const nom = ({ name }: Pieces[number]): string =>
    name.endsWith(JOINTE_AVANT) ? name.slice(0, -JOINTE_AVANT.length) : name
  return pieces.filter(
    (piece, rang) =>
      pieces.findIndex((autre) => autre.content === piece.content && nom(autre) === nom(piece)) ===
      rang
  )
}

/**
 * Les captures du tour, la plus récente d'abord, augmentées de celles qu'une commande vient de rendre.
 * Bornées au plafond d'un envoi : au-delà, aucune ne repartirait, et un long tour en garderait des
 * centaines en mémoire.
 */
export function ajouterLesCaptures(dejaRendues: Pieces, nouvelles: Pieces | undefined): Pieces {
  if (!nouvelles?.length) return dejaRendues
  return sansDoublon([...[...nouvelles].reverse(), ...dejaRendues]).slice(
    0,
    MAX_PIECES_JOINTES_DU_FIL
  )
}

/**
 * LES PIÈCES QUI PARTENT AVEC LE FIL ENTIER : le seul endroit qui les compose.
 *
 * Un fil renvoyé sans session part chez un modèle qui n'a rien vu du tour : sans elles, il lit « reprends la
 * maquette » et « RÉSULTATS : capture prise », et ne reçoit ni maquette ni capture. Les pièces du message
 * courant passent d'abord, puis les dernières captures, puis celles des messages passés : au-delà du
 * plafond, c'est la plus éloignée de la demande qu'on laisse.
 */
export function piecesDuFilEntier(duFil: Pieces, captures: Pieces): Pieces {
  return sansDoublon([
    ...duFil.filter(({ provenance }) => !provenance),
    ...captures,
    ...duFil.filter(({ provenance }) => provenance)
  ]).slice(0, MAX_PIECES_JOINTES_DU_FIL)
}
