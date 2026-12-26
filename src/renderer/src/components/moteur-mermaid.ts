type Mermaid = (typeof import('mermaid'))['default']
type ModuleMermaid = { default: Mermaid }

/**
 * Le moteur de diagrammes n'a pas pu être CHARGÉ : rien n'a été dit de la syntaxe du diagramme.
 * Les navigateurs ne donnent ni code ni classe à cet échec, seulement ce texte ; mermaid charge aussi
 * chaque type de diagramme à la demande, donc l'échec peut arriver pendant le dessin.
 */
export function estUnEchecDeChargement(erreur: unknown): boolean {
  return /dynamically imported module|module script failed/i.test(
    erreur instanceof Error ? erreur.message : String(erreur)
  )
}

/** L'adresse refusée, telle que Chromium la cite, si elle appartient bien à l'app. */
function adresseRefusee(erreur: unknown): URL | undefined {
  const citee = /(?:https?|file):\/\/\S+/.exec(erreur instanceof Error ? erreur.message : '')?.[0]
  if (!citee || !URL.canParse(citee)) return undefined
  const adresse = new URL(citee)
  const page = globalThis.location
  return adresse.protocol === page.protocol && adresse.host === page.host ? adresse : undefined
}

/**
 * Charge mermaid, avec un second essai à une adresse NEUVE.
 *
 * Chromium retient l'échec d'un `import()` pour toute la vie de la page : un fichier absent un
 * instant (cache de Vite réécrit pendant que l'app tourne) privait le fil de tout diagramme jusqu'au
 * rechargement, alors que le serveur le servait de nouveau. Redemander la même adresse rend le même
 * refus ; seule une autre adresse repart au serveur.
 *
 * Mode développement seulement : un fichier COMPILÉ n'expose pas mermaid sous `default`, et rien ne le
 * réécrit pendant que l'app tourne.
 */
export function creerChargeurMermaid(
  charger: () => Promise<ModuleMermaid>,
  chargerAdresse: (adresse: string) => Promise<ModuleMermaid>,
  enDeveloppement: boolean = import.meta.env.DEV
): () => Promise<Mermaid> {
  /** Le moteur obtenu à l'adresse neuve : un seul pour tous les diagrammes suivants. */
  let reprise: Promise<ModuleMermaid> | undefined
  return async () => {
    if (reprise) return (await reprise).default
    try {
      return (await charger()).default
    } catch (erreur) {
      const adresse = enDeveloppement ? adresseRefusee(erreur) : undefined
      if (!adresse) throw erreur
      if (!reprise) {
        adresse.searchParams.set('essai', String(Date.now()))
        const essai = chargerAdresse(adresse.href)
        reprise = essai
        // Un second refus n'est pas retenu : le diagramme suivant repart d'une adresse neuve.
        essai.catch(() => {
          reprise = undefined
        })
      }
      return (await reprise).default
    }
  }
}

export const chargerMermaid = creerChargeurMermaid(
  () => import('mermaid'),
  (adresse) => import(/* @vite-ignore */ adresse)
)
