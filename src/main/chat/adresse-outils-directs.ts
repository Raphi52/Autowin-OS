/**
 * L'ADRESSE DES OUTILS DIRECTS D'UN APPEL, gardée à côté de sa sortie pour que la reprise y rouvre le
 * serveur. Le pourquoi et la réouverture : `outils-directs-repris.ts`.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { adresseOutilsPath } from '../runs/stdout-journal'
import { demarrerServeurOutilsNoeudSkill } from '../skills/skill-node-mcp'
import { isRecord } from '../../shared/is-record'

type Demarrer = typeof demarrerServeurOutilsNoeudSkill

/** Où joindre le serveur d'outils d'un appel. Le jeton n'ouvre que ce serveur, tant qu'il vit. */
interface AdresseOutils {
  port: number
  jeton: string
}

/** L'adresse du serveur d'UN envoi : apprise à son ouverture, rangée au lancement de chaque appel. */
export function adresseDesOutils(demarrer: Demarrer = demarrerServeurOutilsNoeudSkill): {
  demarrer: Demarrer
  ranger(journalPath: string): void
} {
  let adresse: AdresseOutils | undefined
  return {
    demarrer: async (lanceur, options) => {
      const serveur = await demarrer(lanceur, options)
      adresse = { port: serveur.port, jeton: serveur.jeton }
      return serveur
    },
    ranger(journalPath) {
      if (!adresse?.port) return
      writeFile(adresseOutilsPath(journalPath), JSON.stringify(adresse), 'utf8').catch((erreur) =>
        console.warn('[outils directs] adresse non rangée, perdue à un redémarrage :', erreur)
      )
    }
  }
}

export async function adresseRangee(journalPath: string): Promise<AdresseOutils | undefined> {
  let lu: unknown
  try {
    lu = JSON.parse(await readFile(adresseOutilsPath(journalPath), 'utf8'))
  } catch {
    // Tour sans outils directs, ou lancé par une version d'avant : rien à rouvrir.
    return undefined
  }
  return isRecord(lu) && Number.isSafeInteger(lu.port) && typeof lu.jeton === 'string' && lu.jeton
    ? { port: lu.port as number, jeton: lu.jeton }
    : undefined
}
