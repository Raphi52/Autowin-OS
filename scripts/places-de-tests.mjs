/**
 * PLACES DE TESTS DU POSTE — file d'attente commune aux GROS lancements de tests (vitest), au lint complet et au typage
 * de toutes les copies de travail.
 *
 *     node scripts/places-de-tests.mjs      qui tient une place, qui attend, depuis quand
 *
 * Pourquoi : `maxWorkers` borne UN lancement. Chaque fil et chaque copie lance les siens, et le
 * 2026-12-25 il y en a eu 15 en même temps sur 8 cœurs.
 *
 * LES PETITS LANCEMENTS NE FONT PAS LA QUEUE (`tests/place-de-tests.ts` les reconnaît). MESURÉ le 2026-12-26,
 * 6 gros lancements puis 6 petits, trois passages : un petit prend 134 s sans file, 76 s quand seuls les gros
 * attendent, 375 s quand tout le monde fait la queue. Les gros gardent leur moyenne (305 puis 294 s).
 *
 * LE TYPAGE A SA PROPRE FILE, d'une seule place : seul il prend 6 s, 3 cœurs et 1,1 Go ; en concurrence, 197 s en
 * médiane sur trois jours (185 lancements). Derrière une suite de tests, il attendrait des minutes pour rien.
 *
 * LA PLACE EST UN TUYAU NOMMÉ DE WINDOWS, pas un fichier : un seul processus peut l'ouvrir, et le système
 * la rend dès qu'il meurt, même tué de force. Un verrou sur disque resterait à deviner périmé.
 * Les fiches sur disque ne servent qu'à l'ordre d'arrivée et à l'affichage ; perdues, la limite tient encore.
 *
 * ON N'ATTEND JAMAIS SANS FIN : passé `ATTENTE_MAX_MS`, le lancement part sans place, et le dit.
 *
 * Réglage : AUTOWIN_PLACES_DE_TESTS=<nombre>, 0 éteint la file. Hors de Windows, la file ne joue pas.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 2 lancements de 3 fils laissent 2 des 8 cœurs à la fenêtre ; les petits se glissent à côté. */
const PLACES = 2
/** Bien sous le délai qu'un agent demande pour une suite de tests : le lancement garde du temps pour finir. */
export const ATTENTE_MAX_MS = 10 * 60_000
const SONDAGE_MS = 500
const RAPPEL_MS = 30_000
const VARIABLE_DU_PORTEUR = 'AUTOWIN_PLACE_DE_TEST'

/** Dans le registre des suites : le ménage des tests l'épargne déjà, même celui des copies plus anciennes. */
const DOSSIER_DES_FICHES = join(tmpdir(), 'autowin-suites-vitest-en-cours', 'places')

/** La file du typage : ses fiches sous celles des tests, que le ménage des tests épargne. */
export const FILE_DU_TYPAGE = {
  dossier: join(DOSSIER_DES_FICHES, 'typage'),
  tuyau: '\\\\.\\pipe\\autowin-place-de-typage-',
  places: 1
}

/** La file des tests rejoués processeur chargé : deux séries ensemble saturent le poste et font tomber les autres. */
export const FILE_DE_LA_CHARGE = {
  dossier: join(DOSSIER_DES_FICHES, 'charge'),
  tuyau: '\\\\.\\pipe\\autowin-place-de-charge-',
  places: 1,
  attenteMaxMs: 60 * 60_000
}

function vivant(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/** « 45 s », « 3 min 20 s ». */
function duree(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`
}

function retirer(chemin) {
  try {
    rmSync(chemin, { force: true })
  } catch {
    // Fiche ouverte par un autre lecteur : elle partira à la prochaine lecture.
  }
}

/** Les lancements en cours ou en attente, du plus ancien au plus récent. Retire les fiches des processus morts. */
export function lireLaFile(dossier = DOSSIER_DES_FICHES, maintenant = Date.now()) {
  let noms
  try {
    noms = readdirSync(dossier).filter((nom) => nom.endsWith('.json'))
  } catch {
    return []
  }
  const fiches = []
  for (const id of noms) {
    let fiche
    try {
      fiche = JSON.parse(readFileSync(join(dossier, id), 'utf8'))
    } catch {
      continue // en cours d'écriture, ou retirée à l'instant
    }
    // Un numéro de processus se réattribue : une attente plus longue que le maximum est une fiche oubliée.
    const oubliee = !fiche.place && maintenant - fiche.depuis > ATTENTE_MAX_MS + 60_000
    if (vivant(fiche.pid) && !oubliee) fiches.push({ id, ...fiche })
    else retirer(join(dossier, id))
  }
  return fiches.sort((a, b) => a.depuis - b.depuis || a.id.localeCompare(b.id))
}

/** Combien de lancements attendent depuis plus longtemps que `id`. */
export function combienDevant(id, file) {
  const moi = file.findIndex((fiche) => fiche.id === id)
  return file.slice(0, Math.max(0, moi)).filter((fiche) => !fiche.place).length
}

/** Ouvre la première place libre : le tuyau tenu, ou `undefined` si d'autres processus les ont toutes. */
async function ouvrirUnePlace(tuyau, total) {
  for (let place = 1; place <= total; place++) {
    const serveur = await ouvrir(`${tuyau}${place}`)
    if (serveur) return { place, serveur }
  }
  return undefined
}

/** Le fil qui lance : une étape de run porte la première variable, un tour de chat la seconde. */
export function filDuLancement(env) {
  return env.AUTOWIN_CONVERSATION_ID || env.AUTOWIN_FIL_DU_CHAT || undefined
}

/** Ouvre le tuyau `nom` : le serveur, ou `undefined` si un autre processus le tient. */
function ouvrir(nom) {
  return new Promise((fini) => {
    const serveur = createServer((client) => client.destroy())
    serveur.once('error', () => fini(undefined))
    serveur.listen(nom, () => {
      serveur.unref()
      fini(serveur)
    })
  })
}

/**
 * Attend une place et la rend tenue jusqu'à `liberer()` ou la mort du processus.
 *
 * Les messages partent sur la sortie d'ERREUR : la sortie normale porte parfois un rapport JSON que l'app relit.
 */
export async function prendreUnePlace({
  cibles = [],
  env = process.env,
  dossier = DOSSIER_DES_FICHES,
  tuyau = '\\\\.\\pipe\\autowin-place-de-test-',
  places = PLACES,
  attenteMaxMs = ATTENTE_MAX_MS,
  dire = (texte) => process.stderr.write(`${texte}\n`)
}) {
  const sansPlace = { place: undefined, attenteMs: 0, liberer: async () => {} }
  const regle = env.AUTOWIN_PLACES_DE_TESTS ?? ''
  // Le réglage compte les places de tests ; pour les autres files, il ne sert qu'à éteindre (0).
  const total =
    /^\d+$/u.test(regle) && (places === PLACES || regle === '0') ? Number(regle) : places
  if (total === 0 || process.platform !== 'win32') return sansPlace
  // Lancé PAR un test qui tient déjà une place : attendre la sienne bloquerait les deux.
  const porteur = Number(env[VARIABLE_DU_PORTEUR])
  if (porteur && vivant(porteur)) return sansPlace

  const depuis = Date.now()
  const id = `${depuis}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.json`
  const fil = filDuLancement(env)
  const ecrireMaFiche = (place) => {
    try {
      mkdirSync(dossier, { recursive: true })
      const fiche = { pid: process.pid, depuis, cibles, fil, place }
      writeFileSync(join(dossier, id), JSON.stringify(fiche), 'utf8')
    } catch {
      // Disque refusé : l'ordre d'arrivée se perd, pas la limite.
    }
  }
  const partir = (place, serveur) => {
    env[VARIABLE_DU_PORTEUR] = String(process.pid)
    let rendue = false
    return {
      place,
      attenteMs: Date.now() - depuis,
      liberer: async () => {
        if (rendue) return
        rendue = true
        delete env[VARIABLE_DU_PORTEUR]
        retirer(join(dossier, id))
        if (serveur) await new Promise((fini) => serveur.close(fini))
      }
    }
  }

  ecrireMaFiche()
  let prochainRappel = 0
  for (;;) {
    // Personne ne double un lancement arrivé avant lui.
    const devant = combienDevant(id, lireLaFile(dossier))
    const libre = devant === 0 ? await ouvrirUnePlace(tuyau, total) : undefined
    if (libre) {
      ecrireMaFiche(libre.place)
      const prise = partir(libre.place, libre.serveur)
      if (prochainRappel > 0) dire(messageDepart(prise.attenteMs))
      return prise
    }
    const attente = Date.now() - depuis
    if (attente >= attenteMaxMs) {
      retirer(join(dossier, id))
      dire(`${messageDepart(attente)} sans place : aucune ne s'est libérée`)
      return partir()
    }
    if (attente >= prochainRappel) {
      prochainRappel = attente + RAPPEL_MS
      dire(messageAttente(attente, devant))
    }
    await new Promise((fini) => setTimeout(fini, SONDAGE_MS))
  }
}

function messageAttente(ms, devant) {
  const rang = devant > 0 ? `, ${devant} avant lui` : ''
  return `[places de tests] en attente d'une place depuis ${duree(ms)}${rang} [${Math.round(ms)} ms]`
}

function messageDepart(ms) {
  return `[places de tests] départ après ${duree(ms)} d'attente [${Math.round(ms)} ms]`
}

/**
 * Les millisecondes passées à attendre une place, d'après la sortie d'une commande (une ou plusieurs
 * attentes). L'app les retire du temps maximal de ses contrôles : la file n'est pas un test bloqué.
 */
export function attenteDansLaSortie(sortie) {
  let finies = 0
  let enCours = 0
  for (const [, etat, ms] of sortie.matchAll(
    /\[places de tests\] (en attente|départ)[^\n]*?\[(\d+) ms\]/gu
  )) {
    if (etat === 'départ') {
      finies += Number(ms)
      enCours = 0
    } else enCours = Number(ms) + RAPPEL_MS // jusqu'au rappel suivant
  }
  return finies + enCours
}

/** La fiche vient-elle de cette commande ? Un fil peut en avoir deux : la suite qui attend, et un petit test. */
function vientDe({ cibles }, commande) {
  if (cibles.length === 0) return !/\.test\./u.test(commande)
  return cibles.every((cible) => commande.includes(basename(cible)))
}

/** Ce que l'écran doit dire quand `commande`, lancée par le fil `fil`, attend une place ; sinon `null`. */
export function attenteDeLaCommande(
  fil,
  commande,
  dossier = DOSSIER_DES_FICHES,
  maintenant = Date.now()
) {
  if (!fil) return null
  const enAttente = lireLaFile(dossier, maintenant).filter((fiche) => !fiche.place)
  const rang = enAttente.findIndex((fiche) => fiche.fil === fil && vientDe(fiche, commande))
  if (rang < 0) return null
  const depuis = duree(maintenant - enAttente[rang].depuis)
  return `en attente d'une place de test depuis ${depuis} (${rang + 1} sur ${enAttente.length} dans la file)`
}

function afficherLaFile() {
  const file = [
    ...lireLaFile(),
    ...lireLaFile(FILE_DU_TYPAGE.dossier),
    ...lireLaFile(FILE_DE_LA_CHARGE.dossier)
  ]
  if (file.length === 0) console.log('Aucun lancement ne tient ni n’attend de place.')
  for (const { place, depuis, fil, cibles } of file) {
    const etat = place ? `place ${place}` : 'en attente'
    console.log(
      `${etat} · ${duree(Date.now() - depuis)} · ${fil ?? 'sans fil'} · ${cibles.join(' ') || 'suite entière'}`
    )
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) afficherLaFile()
