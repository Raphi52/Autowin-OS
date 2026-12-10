/**
 * LES FILS ENVOYÉS D'UN POSTE À L'AUTRE, SANS ACCORD (demande de l'utilisateur, 2026-12-10 : « on
 * est entre collègues, on ne va pas se nuire »).
 *
 * Un collègue choisi dans la liste du chat, le bouton Importer prend un fil exporté (`.autowin-fil`,
 * `src/main/ipc/export-de-fil.ts`) et le dépose, tel quel, dans MON sous-dossier du Board :
 * `fils-envoyes\<compte du collègue>\<id>.autowin-fil`. Son Autowin relit les `fils-envoyes\<son
 * compte>\` des autres et IMPORTE chaque fichier aussitôt, sans rien lui demander : le fil, et son
 * plan de lots, entre dans sa liste, interrompu ; rien n'y est lancé. Le journal local
 * `fils-recus.jsonl` note chaque envoi AVANT l'import : un redémarrage ne l'importe jamais deux fois.
 *
 * Comme pour les demandes (`demandes-entre-postes.ts`) : chaque poste n'écrit que chez lui, le
 * sous-dossier où le fichier est lu dit seul d'où il vient, et un envoi de plus de 7 jours n'est plus
 * lu ; son expéditeur le retire. Un partage injoignable ne lève jamais : la relève suivante reprend.
 */
import { randomUUID } from 'node:crypto'
import {
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import type { ResultatDEnvoiDeFil, ResultatImportDeFil } from '../../shared/export-de-fil'
import { compteLisible, identifiantLisible } from '../../shared/fils-partages'
import { objetOuNull } from '../../shared/is-record'
import { EXTENSION_DU_PAQUET, type PaquetDeFil } from '../conversations/paquet-de-fil'
import { COLLEGUES_MAX } from './fils-partages'

export const DOSSIER_DES_FILS_ENVOYES = 'fils-envoyes'
export const FICHIER_DES_FILS_RECUS = 'fils-recus.jsonl'
export const DELAI_DE_RELEVE_DES_FILS_MS = 15_000
/** Au-delà, un fil exporté n'est ni envoyé ni lu : un plan entier compressé pèse bien moins. */
export const TAILLE_MAX_D_UN_FIL_ENVOYE = 20 * 1024 * 1024
/** Au-delà, un envoi n'est plus importé, et son expéditeur le retire de son sous-dossier. */
export const JOURS_DES_FILS_ENVOYES = 7
/** Fils importés par expéditeur à chaque relève : les suivants attendent la prochaine. */
export const FILS_IMPORTES_PAR_RELEVE_MAX = 5
const JOUR_MS = 86_400_000
const HEURE_MS = 3_600_000
const SUFFIXE = `.${EXTENSION_DU_PAQUET}`

/** Un envoi lu chez un collègue, et ce que son import a donné ici. */
export interface FilRecu {
  /** Le sous-dossier où il a été lu : seul il dit d'où il vient. */
  compte: string
  id: string
  /** Le titre du fil de départ, tel qu'il a été exporté. */
  titre: string
  resultat: ResultatImportDeFil
}

export interface DependancesDesFilsEnvoyes {
  /** Le dossier du Board et le sous-dossier de CE poste ; `null` = aucun dossier choisi. */
  ou: () => { dossier: string; poste: string } | null
  /** Le dossier de données du poste : le journal des fils reçus. */
  donnees: string
  /** Décode et vérifie un fichier exporté. */
  lire: (
    contenu: Buffer
  ) => Promise<{ ok: true; paquet: PaquetDeFil } | { ok: false; erreur: string }>
  /** Fait entrer le paquet sur ce poste, sans rien demander. */
  importer: (paquet: PaquetDeFil) => Promise<ResultatImportDeFil>
  /** Faux tant que l'import ne peut pas aboutir (plans de lots pas démarrés) : rien n'est noté. */
  pret?: () => boolean
  /** Un envoi vient d'être importé, ou refusé : la liste se redessine, l'utilisateur est prévenu. */
  recu?: (fil: FilRecu) => void
  maintenant?: () => number
  delaiMs?: number
  planifier?: (fn: () => void, ms: number) => { annuler: () => void }
  idAleatoire?: () => string
}

export interface FilsEnvoyesEntrePostes {
  /** Relève tout de suite, puis toutes les `delaiMs`. À appeler quand tous les fils sont chargés. */
  demarrer: () => void
  arreter: () => void
  /** Une relève maintenant ; rend quand elle est finie (celle en cours, s'il y en a une). */
  relever: () => Promise<void>
  /** Dépose le fichier exporté `contenu` pour le collègue `a`. */
  envoyer: (a: unknown, contenu: Buffer) => Promise<ResultatDEnvoiDeFil>
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const cle = (compte: string, id: string): string => `${compte.toLowerCase()}/${id}`

/** L'id d'un fichier `<id>.autowin-fil`, ou `null` : rien d'autre ne se lit, ni provisoire ni piégé. */
function idDuFichier(nom: string): string | null {
  return nom.endsWith(SUFFIXE) ? identifiantLisible(nom.slice(0, -SUFFIXE.length)) : null
}

const titreDuDepart = (paquet: PaquetDeFil): string =>
  paquet.conversations.find((c) => c.id === paquet.depart)?.title || paquet.depart

/** Écrit d'un coup : le collègue ne lit jamais un fichier à moitié copié sur le partage. */
async function ecrireEntier(fichier: string, contenu: Buffer): Promise<void> {
  const provisoire = `${fichier}.${process.pid}.tmp`
  await writeFile(provisoire, contenu)
  try {
    await rename(provisoire, fichier)
  } catch (e) {
    await rm(provisoire, { force: true })
    throw e
  }
}

/** Un vrai dossier, pas un lien : un lien posé chez moi mènerait le ménage chez un autre. */
async function vraiDossier(chemin: string): Promise<boolean> {
  try {
    return (await lstat(chemin)).isDirectory()
  } catch {
    return false
  }
}

export function creerFilsEnvoyesEntrePostes(
  deps: DependancesDesFilsEnvoyes
): FilsEnvoyesEntrePostes {
  const maintenant = deps.maintenant ?? Date.now
  const delaiMs = deps.delaiMs ?? DELAI_DE_RELEVE_DES_FILS_MS
  const idAleatoire = deps.idAleatoire ?? randomUUID
  const planifier =
    deps.planifier ??
    ((fn: () => void, ms: number): { annuler: () => void } => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return { annuler: () => clearTimeout(t) }
    })
  const journal = join(deps.donnees, FICHIER_DES_FILS_RECUS)
  /** Les envois déjà importés (ou refusés) : jamais relus. */
  const recus = new Set<string>()
  /** Les fichiers écartés, par date et taille : un fichier illisible inchangé n'est pas relu. */
  const ecartes = new Map<string, string>()
  let chargement: Promise<void> | null = null
  let releve: Promise<void> | null = null
  let minuteur: { annuler: () => void } | null = null
  let arrete = false
  let dernierMenage: number | null = null

  /** Relit le journal une fois, et ne garde que les lignes encore utiles (un envoi périmé n'est plus lu). */
  async function chargerUneFois(): Promise<void> {
    let texte: string
    try {
      texte = await readFile(journal, 'utf8')
    } catch {
      return
    }
    const limite = maintenant() - (JOURS_DES_FILS_ENVOYES + 1) * JOUR_MS
    const gardees: string[] = []
    const lignes = texte.split('\n').filter((l) => l.trim())
    for (const l of lignes) {
      let o: Record<string, unknown> | null
      try {
        o = objetOuNull(JSON.parse(l))
      } catch {
        continue
      }
      const compte = compteLisible(o?.compte)
      const id = identifiantLisible(o?.id)
      const a = typeof o?.a === 'string' ? Date.parse(o.a) : NaN
      if (!compte || !id) continue
      recus.add(cle(compte, id))
      if (!(a < limite)) gardees.push(l)
    }
    if (gardees.length < lignes.length)
      await writeFile(journal, gardees.length ? `${gardees.join('\n')}\n` : '').catch(
        () => undefined
      )
  }

  function charger(): Promise<void> {
    chargement ??= chargerUneFois()
    return chargement
  }

  /** Retire de MON sous-dossier les envois périmés, que plus aucun collègue ne lira. */
  async function faireLeMenage(dossier: string, moi: string): Promise<void> {
    const chezMoi = join(dossier, moi)
    const racine = join(chezMoi, DOSSIER_DES_FILS_ENVOYES)
    if (!(await vraiDossier(chezMoi)) || !(await vraiDossier(racine))) return
    for (const e of (await readdir(racine, { withFileTypes: true })).slice(0, COLLEGUES_MAX)) {
      // Pour `readdir`, un lien (jonction comprise) n'est pas un dossier.
      const a = e.isDirectory() ? compteLisible(e.name) : null
      if (!a) continue
      for (const nom of await readdir(join(racine, a))) {
        const fichier = join(racine, a, nom)
        try {
          const s = await lstat(fichier)
          if (!s.isFile()) continue
          const age = maintenant() - s.mtimeMs
          const provisoire = nom.endsWith('.tmp') && age > HEURE_MS
          if (provisoire || (idDuFichier(nom) && age > JOURS_DES_FILS_ENVOYES * JOUR_MS))
            await unlink(fichier)
        } catch {
          // Disparu, tenu ou refusé : repris au prochain ménage.
        }
      }
    }
  }

  async function relire(): Promise<void> {
    await charger()
    const ici = deps.ou()
    const moi = ici && compteLisible(ici.poste)
    if (!ici || !moi) return
    if (dernierMenage === null || maintenant() - dernierMenage >= HEURE_MS) {
      dernierMenage = maintenant()
      await faireLeMenage(ici.dossier, moi).catch(() => undefined)
    }
    if (deps.pret && !deps.pret()) return
    let entrees
    try {
      entrees = await readdir(ici.dossier, { withFileTypes: true })
    } catch {
      return
    }
    const comptes = entrees
      .filter((e) => e.isDirectory() && e.name.toLowerCase() !== moi.toLowerCase())
      .flatMap((e) => {
        const compte = compteLisible(e.name)
        return compte ? [compte] : []
      })
      .sort((a, b) => a.localeCompare(b))
      .slice(0, COLLEGUES_MAX)
    for (const compte of comptes) {
      const dossier = join(ici.dossier, compte, DOSSIER_DES_FILS_ENVOYES, moi)
      let noms: string[]
      try {
        noms = await readdir(dossier)
      } catch {
        continue
      }
      let importes = 0
      for (const nom of noms.sort()) {
        if (importes >= FILS_IMPORTES_PAR_RELEVE_MAX) break
        const id = idDuFichier(nom)
        if (!id || recus.has(cle(compte, id))) continue
        const fichier = join(dossier, nom)
        let lu: Awaited<ReturnType<DependancesDesFilsEnvoyes['lire']>>
        try {
          // `lstat` : un lien posé sur le partage ne fait pas lire un fichier de ce poste.
          const s = await lstat(fichier)
          const empreinte = `${s.mtimeMs}:${s.size}`
          if (ecartes.get(fichier) === empreinte) continue
          const lisible =
            s.isFile() &&
            s.size <= TAILLE_MAX_D_UN_FIL_ENVOYE &&
            maintenant() - s.mtimeMs <= JOURS_DES_FILS_ENVOYES * JOUR_MS
          lu = lisible ? await deps.lire(await readFile(fichier)) : { ok: false, erreur: 'écarté' }
          if (!lu.ok) {
            ecartes.set(fichier, empreinte)
            continue
          }
        } catch {
          continue
        }
        // Noté AVANT l'import : un redémarrage entre les deux ne le refait jamais.
        try {
          await mkdir(deps.donnees, { recursive: true })
          await appendFile(
            journal,
            `${JSON.stringify({ compte, id, a: new Date(maintenant()).toISOString() })}\n`
          )
        } catch {
          return
        }
        recus.add(cle(compte, id))
        importes += 1
        let resultat: ResultatImportDeFil
        try {
          resultat = await deps.importer(lu.paquet)
        } catch (e) {
          resultat = { ok: false, raison: message(e) }
        }
        deps.recu?.({ compte, id, titre: titreDuDepart(lu.paquet), resultat })
      }
    }
  }

  function relever(): Promise<void> {
    releve ??= relire()
      .catch(() => undefined)
      .finally(() => {
        releve = null
      })
    return releve
  }

  function prochaine(): void {
    if (arrete) return
    minuteur = planifier(() => {
      void relever().finally(prochaine)
    }, delaiMs)
  }

  return {
    demarrer() {
      arrete = false
      minuteur?.annuler()
      void relever().finally(prochaine)
    },
    arreter() {
      arrete = true
      minuteur?.annuler()
      minuteur = null
    },
    relever,
    async envoyer(aBrut, contenu) {
      const ici = deps.ou()
      if (!ici) return { ok: false, raison: 'aucun dossier du Board choisi.' }
      const a = compteLisible(aBrut)
      if (!a) return { ok: false, raison: 'collègue inconnu.' }
      if (a.toLowerCase() === ici.poste.toLowerCase())
        return { ok: false, raison: 'ce poste est le tien : choisis « Moi » pour importer ici.' }
      if (contenu.length > TAILLE_MAX_D_UN_FIL_ENVOYE)
        return {
          ok: false,
          raison: `fichier trop gros (${Math.ceil(contenu.length / 1024 / 1024)} Mo, ${TAILLE_MAX_D_UN_FIL_ENVOYE / 1024 / 1024} Mo au plus).`
        }
      let lu: Awaited<ReturnType<DependancesDesFilsEnvoyes['lire']>>
      try {
        lu = await deps.lire(contenu)
      } catch (e) {
        lu = { ok: false, erreur: message(e) }
      }
      if (!lu.ok) return { ok: false, raison: lu.erreur }
      const id = idAleatoire()
      const dossier = join(ici.dossier, ici.poste, DOSSIER_DES_FILS_ENVOYES, a)
      try {
        await mkdir(dossier, { recursive: true })
        await ecrireEntier(join(dossier, `${id}${SUFFIXE}`), contenu)
      } catch (e) {
        return { ok: false, raison: `dépôt sur le partage impossible : ${message(e)}` }
      }
      return { ok: true, id, titre: titreDuDepart(lu.paquet), fils: lu.paquet.conversations.length }
    }
  }
}
