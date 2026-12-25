// Un échec d'outil entre au registre des murs par ici, qu'il vienne du modèle (`appels-natifs.ts`) ou
// d'un lancement direct de l'app (`route-directe.ts`) : deux signatures différentes pour un même refus
// le compteraient comme deux défauts, et le diagnostic n'en verrait aucun revenir d'un fil à l'autre.
import { signatureDEchec } from '../chat/chat-turn-messages'
import type { CommandResult } from '../commands/commands'
import { enregistrerMur } from '../runs/murs-store'

/** L'erreur telle que le registre et la relance la lisent. */
export function erreurDeLEchec(resultat: CommandResult): string {
  return String(resultat.ok ? JSON.stringify(resultat.data) : (resultat.error ?? ''))
}

/** Enregistre l'échec pour ce fil et rend sa signature. Sans fil, la signature seule. */
export function noterLeMur(
  conversationId: string | undefined,
  nom: string,
  resultat: CommandResult
): string {
  const signature = signatureDEchec(nom, erreurDeLEchec(resultat))
  if (conversationId) {
    try {
      enregistrerMur(conversationId, signature)
    } catch {
      /* best-effort : c'est un cache d'indice, il ne doit jamais casser le tour */
    }
  }
  return signature
}
