/**
 * LE MARQUEUR DE RETRAIT DU `/gc` — une seule source pour celui qui le pose et celui qui le lit.
 *
 * Le `/gc` (skills/gc/SKILL.md et ses scripts `scripts/gc-*.mjs`) le pose en tête de toute suite,
 * recommandation ou commande qui supprime, vide, désinstalle ou met à la corbeille. Le mode auto
 * (src/renderer/src/components/chat-auto-mode.ts) n'envoie jamais seule une suite qui le porte : elle
 * attend le clic de l'utilisateur, parce que `docker rm` ou une purge ne se rattrapent pas.
 *
 * Avant lui, le mode auto devinait le vocabulaire du `/gc` par une liste de mots : cinq relectures
 * de suite y ont chacune trouvé un mot que le `/gc` écrit lui-même et que la liste ignorait
 * (« dort », `docker rm`, « listés »…). Le marqueur se lit à sa source au lieu de se deviner.
 */
export const MARQUEUR_RETRAIT_GC = '[gc:retrait]'

/*
 * La lecture tolère ce qu'un modèle ou le Markdown font du texte recopié : la casse, des espaces dans
 * les crochets, des crochets échappés (`\[gc:retrait\]`). Se tromper ici ne coûte qu'un clic : une
 * suite qui cite le marqueur sans rien retirer attend l'utilisateur.
 */
const MARQUEUR_LU = /\\?\[\s*gc\s*:\s*retrait\s*\\?\]/iu

/** La suite (ou la commande) porte-t-elle le marqueur de retrait du `/gc` ? */
export function porteLeMarqueurRetraitGc(texte: string): boolean {
  return MARQUEUR_LU.test(texte)
}

/** Pose le marqueur en tête, une seule fois. */
export function marquerRetraitGc(texte: string): string {
  return porteLeMarqueurRetraitGc(texte) ? texte : `${MARQUEUR_RETRAIT_GC} ${texte}`
}
