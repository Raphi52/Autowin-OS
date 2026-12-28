import { verrouillerReservations } from './reservation-fichiers'

/**
 * ATTENDRE UN FICHIER RÉSERVÉ PAR UN AUTRE FIL, SANS DORMIR.
 *
 * Le registre (`reservation-fichiers.ts`) refuse, mais ne disait pas comment attendre : les agents
 * dormaient à durée fixe (13 fois, 112 min le 27/12). Le refus donne maintenant UNE commande, qui
 * sort dès que le fichier est commité, redevenu propre, ou que son bail finit.
 *
 * Une commande plutôt qu'un outil de l'app : l'agent d'une étape de travail n'a que son terminal.
 * Le script est posé À CÔTÉ DU REGISTRE, pas dans le dossier du lancement, qui disparaît avec lui :
 * après un redémarrage de l'app, la même commande marche encore et retrouve sa place dans la file.
 *
 * Les règles d'écriture ne changent pas. Le fichier libéré est remis au premier de la file par une
 * réservation ordinaire, antidatée pour ne durer que 5 min tant qu'il n'a rien modifié ; sa première
 * modification la remplace par un bail complet.
 *
 * `scripts/attendre-fin.ps1` reste l'outil pour la fin d'un TRAVAIL (journal, processus).
 *
 * Toutes les fonctions exportées sauf `scriptAttente` sont AUTOPORTÉES : sérialisées telles quelles.
 */

export interface IoAttente {
  verrouiller: (registre: string) => () => void
  lire: (chemin: string) => string | undefined
  ecrire: (chemin: string, texte: string) => void
  estPropre: (chemin: string) => boolean | undefined
  vivant: (pid: number) => boolean
}

export interface DemandeAttente {
  fil: string
  cles: string[]
  /** Premier refus : c'est lui qui donne le rang. */
  depuis: number
  /** Dernier passage de la commande d'attente, ou dernier refus. */
  vu: number
  /** 0 = refusé, mais aucune commande n'attend : ne bloque personne. */
  pid: number
  /** Fichiers encore tenus par un autre au dernier passage. */
  tenus: string[]
  /** Attente croisée découverte par l'AUTRE fil, pour la commande de ce numéro. */
  croise?: { pid: number; texte: string }
}

export type EtatAttente =
  { etat: 'libre' } | { etat: 'attend'; texte: string } | { etat: 'croise'; texte: string }

/** Retient qu'un fil vient d'être refusé : son rang d'attente, et de quoi reconnaître son `sleep`. */
export function noterRefusReservation(
  io: Pick<IoAttente, 'verrouiller' | 'lire' | 'ecrire'>,
  conf: { fil: string; registre: string },
  chemin: string,
  maintenant: number,
  windows: boolean,
  bailMs = 1_800_000
): void {
  const fichier = conf.registre + '.attentes'
  const n = chemin.replace(/\\/g, '/').replace(/\/+$/, '')
  const cle = windows ? n.toLowerCase() : n
  let liberer: (() => void) | undefined
  try {
    liberer = io.verrouiller(conf.registre)
    let liste: DemandeAttente[] = []
    try {
      const lu = JSON.parse(io.lire(fichier) || '[]')
      if (Array.isArray(lu)) liste = lu
    } catch {
      // File illisible : on repart d'une file vide, les commandes en cours s'y réinscrivent.
    }
    liste = liste.filter((d) => d && maintenant - d.vu < bailMs)
    const deja = liste.find((d) => d.fil === conf.fil && d.cles.length === 1 && d.cles[0] === cle)
    if (deja) deja.vu = maintenant
    else
      liste.push({
        fil: conf.fil,
        cles: [cle],
        depuis: maintenant,
        vu: maintenant,
        pid: 0,
        tenus: [cle]
      })
    io.ecrire(fichier, JSON.stringify(liste))
  } catch {
    // Noter le refus sert l'attente ; le refus lui-même est déjà rendu.
  } finally {
    liberer?.()
  }
}

/** UN passage de la commande d'attente : inscrit le demandeur, puis lui remet les fichiers s'ils sont à lui. */
export function passageAttente(
  io: IoAttente,
  conf: { fil: string; registre: string },
  chemins: readonly string[],
  pid: number,
  maintenant: number,
  windows: boolean,
  bailMs = 1_800_000,
  remiseMs = 300_000
): EtatAttente {
  type Bail = { fil: string; at: number; attribue?: number; enCours?: boolean }
  const fichier = conf.registre + '.attentes'
  const cles = chemins.map((c) => {
    const n = c.replace(/\\/g, '/').replace(/\/+$/, '')
    return windows ? n.toLowerCase() : n
  })
  function objet(chemin: string): Record<string, Bail> {
    try {
      const lu = JSON.parse(io.lire(chemin) || '{}')
      if (lu && typeof lu === 'object' && !Array.isArray(lu)) return lu
    } catch {
      // Même politique que `reserverOuRefuser` : un registre illisible repart vide.
    }
    return {}
  }
  function baux(): Record<string, Bail> {
    const r: Record<string, Bail> = Object.create(null)
    for (const enCours of [false, true])
      for (const [cle, v] of Object.entries(objet(conf.registre + (enCours ? '.en-cours' : ''))))
        if (v && typeof v.fil === 'string' && maintenant - v.at < bailMs)
          if (!enCours || v.fil !== conf.fil) r[cle] = { ...v, enCours }
    return r
  }
  // git est interrogé HORS du verrou : le tenir le temps d'un `git status` ferait refuser les
  // modifications des autres fils.
  const avant = baux()
  const propres = cles.map((cle, i) => {
    const b = avant[cle]
    // Moins de 2 s après l'accord, le fichier peut être encore propre : l'écriture arrive.
    return (
      !!b &&
      b.fil !== conf.fil &&
      !b.attribue &&
      !b.enCours &&
      maintenant - b.at >= 2000 &&
      io.estPropre(chemins[i]) === true
    )
  })
  const liberer = io.verrouiller(conf.registre)
  try {
    const tous = baux()
    const tenus = cles.filter((cle, i) => {
      const b = tous[cle]
      if (!b || b.fil === conf.fil) return false
      return !(propres[i] && b.at === avant[cle].at && b.fil === avant[cle].fil && !b.enCours)
    })
    let liste: DemandeAttente[] = []
    try {
      const lu = JSON.parse(io.lire(fichier) || '[]')
      if (Array.isArray(lu)) liste = lu
    } catch {
      // File illisible : chacun s'y réinscrit au passage suivant.
    }
    liste = liste.filter((d) => d && maintenant - d.vu < bailMs)
    const memes = (d: DemandeAttente): boolean =>
      d.fil === conf.fil && d.cles.join('\n') === cles.join('\n')
    const ancienne = liste.find(memes)
    // Le rang part du premier refus de ce fil sur l'un de ces fichiers.
    const refus = liste.filter((d) => d.fil === conf.fil && d.cles.every((c) => cles.includes(c)))
    const moi: DemandeAttente = {
      fil: conf.fil,
      cles,
      depuis: Math.min(maintenant, ...refus.map((d) => d.depuis)),
      vu: maintenant,
      pid,
      tenus
    }
    liste = liste.filter((d) => !memes(d))
    const active = (d: DemandeAttente): boolean =>
      d.pid > 0 && maintenant - d.vu < 60_000 && io.vivant(d.pid)
    const finir = (): void => io.ecrire(fichier, JSON.stringify([...liste, moi]))

    if (ancienne?.croise && ancienne.croise.pid === pid) {
      moi.pid = 0
      finir()
      return { etat: 'croise', texte: ancienne.croise.texte }
    }

    if (!tenus.length) {
      const devant = liste.find(
        (d) =>
          d.fil !== conf.fil &&
          active(d) &&
          d.cles.some((c) => cles.includes(c)) &&
          // Celui qui attend AUSSI un fichier encore tenu ailleurs ne retient pas celui-ci.
          d.tenus.every((c) => cles.includes(c)) &&
          (d.depuis < moi.depuis || (d.depuis === moi.depuis && d.fil < moi.fil))
      )
      if (devant) {
        finir()
        return { etat: 'attend', texte: `${devant.fil} l'attendait avant toi, il passe d'abord` }
      }
      const registre = objet(conf.registre)
      for (const cle of cles)
        if (tous[cle]?.fil !== conf.fil)
          registre[cle] = {
            fil: conf.fil,
            at: maintenant - bailMs + remiseMs,
            attribue: maintenant
          }
      io.ecrire(conf.registre, JSON.stringify(registre))
      // Le rang est consommé : une prochaine attente repart en queue de file.
      liste = liste.filter((d) => !refus.includes(d))
      io.ecrire(fichier, JSON.stringify(liste))
      return { etat: 'libre' }
    }

    // ATTENTE CROISÉE : suivre « attend un fichier tenu par » jusqu'à revenir à soi.
    type Pas = { demande: DemandeAttente; cle: string }
    const suivre = (demande: DemandeAttente, vus: string[]): Pas[] | undefined => {
      for (const cle of demande.tenus) {
        const tenant = tous[cle]?.fil
        if (!tenant) continue
        if (tenant === conf.fil) return [{ demande, cle }]
        if (vus.includes(tenant)) continue
        for (const d of liste)
          if (d.fil === tenant && active(d)) {
            const suite = suivre(d, [...vus, tenant])
            if (suite) return [{ demande, cle }, ...suite]
          }
      }
      return undefined
    }
    const cycle = suivre(moi, [conf.fil])
    if (cycle) {
      const textes = cycle.map((pas, i) => {
        const precedent = cycle[(i + cycle.length - 1) % cycle.length]
        const suivant = cycle[(i + 1) % cycle.length]
        return (
          `Attente croisée : tu attends ${pas.cle}, tenu par ${suivant.demande.fil}, pendant que ` +
          `${precedent.demande.fil} attend ${precedent.cle}, que tu tiens. Attendre ne débloquera rien. ` +
          `Libère ${precedent.cle} d'abord : commite-le s'il est fini et que tu en as le droit. ` +
          `Sinon avance sur le reste, ou termine en disant que ${pas.cle} manque et que ${suivant.demande.fil} le tient.`
        )
      })
      // Les autres commandes du cercle le disent aussi à leur agent, à leur prochain passage.
      cycle.forEach((pas, i) => {
        if (pas.demande !== moi) pas.demande.croise = { pid: pas.demande.pid, texte: textes[i] }
      })
      moi.pid = 0
      finir()
      return { etat: 'croise', texte: textes[0] }
    }
    finir()
    const b = tous[tenus[0]]
    const reste = Math.max(1, Math.ceil((b.at + bailMs - maintenant) / 60_000))
    return {
      etat: 'attend',
      texte: `${tenus[0]} est tenu par ${b.fil}, libre à son commit ou dans ${reste} min au plus sans nouvelle modification`
    }
  } finally {
    liberer()
  }
}

/** La boucle de la commande d'attente. Codes : 0 à toi · 2 mauvais appel · 3 encore tenu · 5 attente croisée. */
export async function lancerAttente(
  passage: typeof passageAttente,
  verrouiller: (registre: string) => () => void,
  args: readonly string[]
): Promise<number> {
  const fs = process.getBuiltinModule('node:fs')
  const path = process.getBuiltinModule('node:path')
  const cp = process.getBuiltinModule('node:child_process')
  const dire = (t: string): void => void fs.writeSync(1, `[attendre-fichier] ${t}\n`)
  const [script, fil, ...fichiers] = args
  const registre = script.replace(/\.attendre\.mjs$/, '')
  if (!fil || !fichiers.length || registre === script) {
    dire('usage : node <registre>.attendre.mjs <fil> <fichier> [<fichier>…]')
    return 2
  }
  const chemins = [...new Set(fichiers.map((f) => path.resolve(f)))]
  const io: IoAttente = {
    verrouiller,
    lire: (p) => {
      try {
        return fs.readFileSync(p, 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
        return undefined
      }
    },
    ecrire: (p, t) => {
      const tmp = `${p}.${process.pid}.tmp`
      fs.writeFileSync(tmp, t)
      try {
        fs.renameSync(tmp, p)
      } catch (e) {
        fs.rmSync(tmp, { force: true })
        throw e
      }
    },
    estPropre: (c) => {
      // Le chemin peut venir du registre, en minuscules sous Windows : git y verrait un fichier
      // inconnu, donc « propre », et remettrait un fichier encore modifié.
      let dossier: string
      try {
        dossier = fs.realpathSync.native(path.dirname(c))
      } catch {
        return undefined
      }
      const magie = process.platform === 'win32' ? ':(icase,literal)' : ':(literal)'
      // Sans verrou facultatif : interroger git en boucle ne doit pas faire échouer le commit attendu.
      const r = cp.spawnSync(
        'git',
        ['--no-optional-locks', 'status', '--porcelain', '--', magie + path.basename(c)],
        { cwd: dossier, encoding: 'utf8', timeout: 5000, windowsHide: true }
      )
      return r.status === 0 ? !String(r.stdout || '').trim() : undefined
    },
    vivant: (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM'
      }
    }
  }
  const debut = Date.now()
  let dit = 0
  let dernier = ''
  let panne = 0
  for (;;) {
    try {
      const r = passage(
        io,
        { fil, registre },
        chemins,
        process.pid,
        Date.now(),
        process.platform === 'win32'
      )
      panne = 0
      if (r.etat === 'libre') {
        dire(
          `Libre, à toi (attente : ${Math.round((Date.now() - debut) / 1000)} s). Gardé 5 min pour ${fil} : relis-le, il a pu changer, puis modifie-le.`
        )
        return 0
      }
      dernier = r.texte
      if (r.etat === 'croise') {
        dire(dernier)
        return 5
      }
    } catch (e) {
      // Registre occupé un instant : on repasse. Dix échecs de suite se disent.
      if (++panne >= 10) throw e
    }
    // Sous le délai par défaut d'une commande (5 min, DELAI_COMMANDE_DEFAUT_MS) : au-delà, le CLI la
    // pousserait en arrière-plan et le fichier serait remis à un agent parti ailleurs.
    if (Date.now() - debut > 4 * 60_000) {
      dire(`Encore tenu : ${dernier}. Relance la même commande, ta place est gardée.`)
      return 3
    }
    if (dernier && Date.now() - dit > 60_000) {
      dire(`J'attends : ${dernier}.`)
      dit = Date.now()
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
}

/**
 * Le geste écrit dans le refus. Pose le script près du registre s'il manque ou s'il a changé.
 * `undefined` = script impossible à poser : le refus part sans promettre une commande absente.
 */
export function gesteAttente(
  registre: string,
  source: string,
  fil: string,
  chemin: string
): string | undefined {
  const fs = process.getBuiltinModule('node:fs')
  const script = registre + '.attendre.mjs'
  const lu = (): string => {
    try {
      return fs.readFileSync(script, 'utf8')
    } catch {
      return ''
    }
  }
  if (lu() !== source) {
    const tmp = `${script}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, source, 'utf8')
      fs.renameSync(tmp, script)
    } catch {
      fs.rmSync(tmp, { force: true })
      // Une version voisine déjà en place fait l'affaire.
      if (!lu()) return undefined
    }
  }
  const barres = (p: string): string => p.replace(/\\/g, '/')
  return `node "${barres(script)}" ${fil} "${barres(chemin)}"`
}

/**
 * Refuse un `sleep` ou une boucle lancés pour attendre une réservation, avec le geste à la place.
 *
 * Deux conditions ENSEMBLE, pour laisser libres les autres pauses : le fil est vraiment devant un
 * fichier tenu par un autre (refusé dessus, ou nommé dans l'appel), ET l'appel dit que c'est cela
 * qu'il attend, soit en une commande qui ne fait que patienter, soit dans sa description.
 */
export function refusSommeilReservation(
  io: Pick<IoAttente, 'lire'>,
  conf: { fil: string; registre: string },
  appel: { commande: string; description?: string },
  maintenant: number,
  geste: (chemin: string) => string | undefined,
  bailMs = 1_800_000
): string | undefined {
  const { commande } = appel
  const PAUSE =
    /(?:^|[;&|(\s])(?:sleep|start-sleep(?:\s+-s(?:econds)?)?)\s+(\d+(?:\.\d+)?)([smh]?)/gi
  let secondes = 0
  for (const m of commande.matchAll(PAUSE))
    secondes += Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1)
  if (!secondes) return undefined
  if (secondes < 30 && !/\b(?:until|while|for)\b/i.test(commande)) return undefined

  const description = appel.description ?? ''
  const texte = (description + '\n' + commande).toLowerCase().replace(/\\/g, '/')
  const parleDeReservation = /r[ée]serv|\bbail\b/.test(texte)
  const lireJson = (p: string): unknown => {
    try {
      return JSON.parse(io.lire(p) || 'null')
    } catch {
      return undefined
    }
  }
  const registre = (lireJson(conf.registre) ?? {}) as Record<string, { fil: string; at: number }>
  const lues = lireJson(conf.registre + '.attentes')
  const refuses = (Array.isArray(lues) ? (lues as DemandeAttente[]) : [])
    .filter((d) => d && d.fil === conf.fil && maintenant - d.vu < bailMs)
    .sort((a, b) => b.vu - a.vu)
    .flatMap((d) => d.cles)
  const nomme = (cle: string): boolean =>
    texte.includes(cle.slice(cle.lastIndexOf('/') + 1).toLowerCase())
  const tenus = Object.keys(registre).filter((cle) => {
    const b = registre[cle]
    return b && b.fil !== conf.fil && maintenant - b.at < bailMs
  })
  const attendus = refuses.filter((cle) => tenus.includes(cle))
  const cible =
    attendus.find(nomme) ?? (parleDeReservation ? (attendus[0] ?? tenus.find(nomme)) : undefined)
  if (!cible) return undefined

  const PASSIFS =
    /^(?:sleep|start-sleep|date|get-date|echo|printf|write-output|write-host|ls|dir|stat|get-item|get-content|tail|head|cat|grep|wc|seq|cd|true|:|test|\[|\[\[|exit|break|for|done|fi|git\s+(?:-C\s+\S+\s+)?(?:status|log|diff|show))(?=\s|$)/i
  const passive = commande
    .replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, 'x')
    .replace(/(^|\s)#.*$/gm, '')
    .split(/[;&|\n]+/)
    .map((s) => s.trim().replace(/^(?:(?:until|while|do|then|if|else|!|\(|\{|\})(?:\s+|$))+/i, ''))
    .every((s) => !s || /^\$?\w+=/.test(s) || PASSIFS.test(s))
  const ditQuIlAttend =
    /r[ée]serv/i.test(description) &&
    /\b(?:attend\w*|attente|wait\w*|fin de|lapse\w*|expir\w*)/i.test(description) &&
    !/\btests?\b/i.test(description)
  if (!passive && !ditQuIlAttend) return undefined

  const commandeAttente = geste(cible)
  if (!commandeAttente) return undefined
  return (
    `Pause refusée : tu attends ${cible}, réservé par ${registre[cible].fil}. Une durée fixe continue de dormir ` +
    `quand le fichier se libère, et ne te le garde pas. Lance à la place, au premier plan : ${commandeAttente} — ` +
    `elle rend la main dès que le fichier est à toi, et dit tout de suite si vous vous attendez l'un l'autre.`
  )
}

/** Le script complet posé près du registre (`<registre>.attendre.mjs`). */
export function scriptAttente(): string {
  return `// Écrit par Autowin (src/shared/attente-fichier-reserve.ts) : attendre un fichier réservé par un autre fil.
const verrouillerReservations = ${verrouillerReservations.toString()};
const passageAttente = ${passageAttente.toString()};
const lancerAttente = ${lancerAttente.toString()};
process.exitCode = await lancerAttente(passageAttente, verrouillerReservations, process.argv.slice(1));
`
}
