/**
 * COMBIEN D'UN FICHIER VIENT D'UNE DEMANDE — la part de chaque bâtiment qu'elle allume dans la ville.
 *
 * Le journal des écritures garde l'empreinte de chaque ligne écrite ; à défaut, le commit du fil. Une ligne du fichier D'AUJOURD'HUI
 * dont l'empreinte est dans la demande vient d'elle : ce qui a été réécrit depuis ne compte plus, et la
 * part ne dépasse jamais 100 %. Les lignes qui ne disent rien (`}`, vides) sont dans tous les fichiers :
 * elles ne comptent ni pour l'un ni pour l'autre.
 *
 * Le fichier est découpé en ses classes et fonctions, pour dire aussi QUELS étages la demande a écrits.
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BatimentDeVille,
  DemandeDeVille,
  ProjetDeVille,
  VilleDuPoste
} from '../../shared/ville'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { enParallele } from '../fichiers/parallele-borne'
import { empreinteCourte, lignesDeLaDemande, type EcrituresParTour } from './fichiers-des-demandes'
import { creerLecteurDesCommits, type CommitDuFil } from './lignes-des-commits'

export const BLOCS_MAX = 5
/** Au-delà, un fichier est produit par un outil : le lire figerait l'app pour rien. */
const OCTETS_MAX = 1_500_000
const LECTURES_ENSEMBLE = 16
/** Un `git log` occupe un cœur : l'un après l'autre, les dépôts additionnaient leurs attentes. */
const HISTORIQUES_ENSEMBLE = 4

const DECLARATION =
  /^ {0,2}(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|interface|enum|def|func|fn|struct)\s+([\w$]+)/
const CONSTANTE = /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)/
const SIGNIFICATIVE = /\w\W*\w\W*\w/

export interface FichierMesure extends BatimentDeVille {
  /** L'empreinte de chaque ligne qui compte, et le bloc où elle est. */
  empreintes: Float64Array
  blocDeLaLigne: Uint8Array
}

interface Bloc {
  nom: string
  lignes: number
  /** Les blocs du fichier réunis dans celui-ci. */
  de: number[]
}

/** Réunit les plus petits blocs à leur voisin : au plus `BLOCS_MAX`, nommés d'après le plus gros. */
function reunir(blocs: readonly Bloc[]): Bloc[] {
  const reste = blocs.map((b) => ({ ...b, de: [...b.de] }))
  while (reste.length > BLOCS_MAX) {
    const i = reste.reduce((min, b, k) => (b.lignes < reste[min].lignes ? k : min), 0)
    const petit = reste[i]
    const voisin = reste[i ? i - 1 : 1]
    if (petit.lignes > voisin.lignes) voisin.nom = petit.nom
    voisin.lignes += petit.lignes
    voisin.de.push(...petit.de)
    reste.splice(i, 1)
  }
  return reste
}

export function mesurerLeFichier(texte: string): FichierMesure {
  const blocs: Bloc[] = [{ nom: '', lignes: 0, de: [0] }]
  const empreintes: number[] = []
  const origine: number[] = []
  for (const ligne of texte.split(/\r?\n/)) {
    const nom = (DECLARATION.exec(ligne) ?? CONSTANTE.exec(ligne))?.[1]
    // Ce qui précède la première déclaration (imports, en-tête) lui revient.
    if (nom && !blocs[0].nom) blocs[0].nom = nom
    else if (nom) blocs.push({ nom, lignes: 0, de: [blocs.length] })
    if (!SIGNIFICATIVE.test(ligne)) continue
    blocs[blocs.length - 1].lignes += 1
    empreintes.push(empreinteCourte(exactLineFingerprint(ligne)))
    origine.push(blocs.length - 1)
  }
  const reunis = reunir(blocs)
  const versReuni = new Map(reunis.flatMap((b, k) => b.de.map((ancien) => [ancien, k] as const)))
  return {
    lignes: empreintes.length,
    blocs: reunis.map(({ nom, lignes }) => ({ nom, lignes })),
    empreintes: Float64Array.from(empreintes),
    blocDeLaLigne: Uint8Array.from(origine, (b) => versReuni.get(b) ?? 0)
  }
}

/** Les lignes du fichier qui viennent de cette demande, bloc par bloc. */
export function lignesParBloc(fichier: FichierMesure, ecrites: ReadonlySet<number>): number[] {
  const total = fichier.blocs.map(() => 0)
  fichier.empreintes.forEach((empreinte, i) => {
    if (ecrites.has(empreinte)) total[fichier.blocDeLaLigne[i]] += 1
  })
  return total
}

interface FilDeVille {
  id: string
  messages: readonly { role: string; orientation?: boolean; turnId?: string; messageId?: string }[]
}

/** Où commence, dans son fil, la demande que la ville nomme `<fil>/<message>` ou `<fil>/rang:N`. */
function rangDansLeFil(fil: FilDeVille, cle: string): number {
  const message = cle.slice(fil.id.length + 1)
  const rang = /^rang:(\d+)$/.exec(message)
  return rang ? Number(rang[1]) : fil.messages.findIndex((m) => m.messageId === message)
}

/** Un commit revient à la dernière demande du fil qui a écrit ce fichier avant lui. */
function lignesCommitees(
  commits: readonly CommitDuFil[],
  duFil: readonly DemandeDeVille[],
  demande: DemandeDeVille,
  chemin: string
): Set<number> | null {
  let lignes: Set<number> | null = null
  for (const commit of commits) {
    const siennes = commit.fil === demande.conversationId ? commit.lignes.get(chemin) : undefined
    if (!siennes) continue
    const auteure = duFil.findLast(
      (d) =>
        (d.debut ?? Number.POSITIVE_INFINITY) <= commit.quand &&
        d.fichiers.some((f) => f.toLowerCase() === chemin)
    )
    if (auteure?.cle !== demande.cle) continue
    lignes ??= new Set()
    for (const empreinte of siennes) lignes.add(empreinte)
  }
  return lignes
}

export function creerMesureDeVille(deps: {
  /** Le dossier de données de l'app, où vivent les copies de travail des fils. */
  racine: string
  lireCommits?: ReturnType<typeof creerLecteurDesCommits>
}): (
  ville: VilleDuPoste,
  conversations: readonly FilDeVille[],
  ecritures: EcrituresParTour
) => Promise<VilleDuPoste> {
  const lireCommits = deps.lireCommits ?? creerLecteurDesCommits()
  const connus = new Map<string, { signature: string; mesure: FichierMesure | null }>()

  async function lire(chemin: string): Promise<FichierMesure | null> {
    const infos = await stat(chemin).catch(() => null)
    if (!infos?.isFile()) return null
    const signature = `${infos.size}:${infos.mtimeMs}`
    const connu = connus.get(chemin)
    if (connu?.signature === signature) return connu.mesure
    const texte = infos.size > OCTETS_MAX ? '' : await readFile(chemin, 'utf8').catch(() => '')
    // Une image ou une base n'a pas de lignes à compter.
    const mesure = !texte || texte.includes('\0') ? null : mesurerLeFichier(texte)
    connus.set(chemin, { signature, mesure })
    return mesure
  }

  return async (ville, conversations, ecritures) => {
    const fils = new Map(conversations.map((c) => [c.id, c]))
    const prepares: {
      projet: ProjetDeVille
      mesures: Map<string, FichierMesure>
      parFil: Map<string, DemandeDeVille[]>
      mesurees: { d: DemandeDeVille; manquants: string[]; ecrites: Record<string, number[]> }[]
    }[] = []
    const historiques: {
      projet: ProjetDeVille
      dossier: string
      fils: Set<string>
      voulus: Set<string>
    }[] = []
    for (const projet of ville.projets) {
      // Où lire un fichier : le dossier de la demande la plus récente qui l'a écrit, puis sa copie.
      const lieux = new Map<string, Set<string>>()
      for (const d of projet.demandes.toReversed()) {
        const dossier = d.collegue ? undefined : ville.fils[d.conversationId]?.dossier
        if (!dossier) continue
        for (const chemin of d.fichiers) {
          const ou = lieux.get(chemin.toLowerCase()) ?? new Set<string>()
          ou.add(join(dossier, chemin))
          ou.add(join(deps.racine, 'copies-de-taches', d.conversationId, chemin))
          lieux.set(chemin.toLowerCase(), ou)
        }
      }
      const mesures = new Map<string, FichierMesure>()
      const file = [...lieux]
      await Promise.all(
        Array.from({ length: LECTURES_ENSEMBLE }, async () => {
          for (let suivant = file.pop(); suivant; suivant = file.pop())
            for (const chemin of suivant[1]) {
              const mesure = await lire(chemin)
              if (!mesure) continue
              mesures.set(suivant[0], mesure)
              break
            }
        })
      )
      const parFil = new Map<string, DemandeDeVille[]>()
      const mesurees = projet.demandes.map((d) => {
        const fil = d.collegue ? undefined : fils.get(d.conversationId)
        const rangs =
          fil && d.fichiers.length
            ? [d.cle, ...(d.suites ?? [])]
                .map((cle) => rangDansLeFil(fil, cle))
                .filter((r) => r >= 0)
            : []
        if (!fil || !rangs.length)
          return { d, manquants: [] as string[], ecrites: {} as Record<string, number[]> }
        parFil.set(fil.id, [...(parFil.get(fil.id) ?? []), d])
        const dossier = ville.fils[d.conversationId]?.dossier ?? ''
        const lignes = rangs.map((rang) => lignesDeLaDemande(fil, rang, ecritures, dossier))
        const ecrites: Record<string, number[]> = {}
        const manquants: string[] = []
        for (const chemin of new Set(d.fichiers.map((f) => f.toLowerCase()))) {
          const mesure = mesures.get(chemin)
          const siennes = new Set(lignes.flatMap((l) => [...(l.get(chemin) ?? [])]))
          if (mesure && siennes.size) ecrites[chemin] = lignesParBloc(mesure, siennes)
          else if (mesure) manquants.push(chemin)
        }
        return { d, manquants, ecrites }
      })

      // Le journal n'a pas toujours les lignes : les commits du fil les donnent, dossier par dossier.
      const parDossier = new Map<string, { fils: Set<string>; voulus: Set<string> }>()
      for (const { d, manquants } of mesurees) {
        const dossier = ville.fils[d.conversationId]?.dossier
        if (!dossier || !manquants.length) continue
        const cible = parDossier.get(dossier) ?? { fils: new Set(), voulus: new Set() }
        cible.fils.add(d.conversationId)
        for (const chemin of manquants) cible.voulus.add(chemin)
        parDossier.set(dossier, cible)
      }
      for (const [dossier, cible] of parDossier) historiques.push({ projet, dossier, ...cible })
      prepares.push({ projet, mesures, parFil, mesurees })
    }

    const lus = await enParallele(historiques, HISTORIQUES_ENSEMBLE, (h) =>
      lireCommits(h.dossier, [...h.fils], h.voulus)
    )
    const projets = prepares.map(({ projet, mesures, parFil, mesurees }) => {
      const commits = lus.flatMap((siens, i) => (historiques[i].projet === projet ? siens : []))
      for (const { d, manquants, ecrites } of mesurees)
        for (const chemin of manquants) {
          const mesure = mesures.get(chemin)
          const siennes = lignesCommitees(commits, parFil.get(d.conversationId) ?? [], d, chemin)
          if (mesure && siennes) ecrites[chemin] = lignesParBloc(mesure, siennes)
        }

      return {
        ...projet,
        batiments: Object.fromEntries(
          // Rangés : l'ordre des fins de lecture ferait passer une ville inchangée pour une neuve.
          [...mesures]
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([cle, { lignes, blocs }]) => [cle, { lignes, blocs }])
        ),
        demandes: mesurees.map(({ d, ecrites }) =>
          Object.keys(ecrites).length ? { ...d, ecrites } : d
        )
      }
    })
    return { ...ville, projets }
  }
}
