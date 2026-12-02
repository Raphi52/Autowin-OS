/**
 * Vérifie la syntaxe d'un schéma ```mermaid avant de le montrer dans le fil (code 0 = valide, 1 = invalide).
 *
 * Le fil ne rattrape pas une syntaxe fausse : le bloc retombe sur son texte source, et l'utilisateur voit
 * du code au lieu du schéma. Ce script passe le texte au MÊME analyseur que le fil (le paquet `mermaid` du
 * dépôt), dans un document simulé : il ne dessine rien, il dit seulement si le fil saura le dessiner.
 *
 * Usage : node scripts/mermaid-syntaxe.mjs <fichier.mmd>
 * Sortie : une ligne JSON { valide, type } ou { valide: false, erreur }.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

async function chargerMermaid() {
  // Mermaid lit `window` et `document` dès son chargement : un document simulé suffit pour l'analyse.
  if (!globalThis.document) {
    const { Window } = await import('happy-dom')
    const fenetre = new Window()
    globalThis.window = fenetre
    globalThis.document = fenetre.document
  }
  const mermaid = (await import('mermaid')).default
  mermaid.initialize({ startOnLoad: false })
  return mermaid
}

/** Rend { valide: true, type } ou { valide: false, erreur } — jamais d'exception. */
export async function verifierMermaid(texte) {
  const mermaid = await chargerMermaid()
  try {
    const resultat = await mermaid.parse(texte)
    return { valide: true, type: resultat.diagramType }
  } catch (erreur) {
    const message = String(erreur?.message ?? erreur)
      .split('\n')
      .slice(0, 4)
      .join(' ')
      .trim()
    return { valide: false, erreur: message }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fichier = process.argv[2]
  if (!fichier) {
    console.error('Usage : node scripts/mermaid-syntaxe.mjs <fichier.mmd>')
    process.exit(2)
  }
  const verdict = await verifierMermaid(readFileSync(fichier, 'utf8'))
  console.log(JSON.stringify(verdict))
  process.exit(verdict.valide ? 0 : 1)
}
