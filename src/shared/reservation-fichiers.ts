/**
 * RÉSERVATION DES FICHIERS ENTRE FILS (2026-10-22).
 *
 * Plusieurs fils de chat travaillent dans le MÊME dossier (`D:\AutoWinOS`). Jusqu'ici, seule une
 * règle écrite (constitution, réflexe 14) disait « fichier déjà modifié par un autre = son travail ».
 * Quand deux fils écrivent le même fichier non commité, aucun des deux ne peut plus le publier : la
 * publication du chat refuse un fichier dont elle ne peut pas prouver toutes les lignes
 * (`chat-turn-publication.ts`, motif `touche-par-un-autre-fil`).
 *
 * La règle, comme les équipes d'agents de Claude Code (« chaque coéquipier possède ses fichiers ») :
 * - le premier fil qui édite un fichier le RÉSERVE ; chacune de ses éditions renouvelle le bail ;
 * - un autre fil est refusé, avec le nom du fil propriétaire, tant que le fichier reste modifié et
 *   non commité ET que le propriétaire l'a édité depuis moins que le bail ;
 * - la réservation tombe dès que le fichier est commité (git le dit propre), ou à la fin du bail.
 * - un fichier HORS dépôt git (état inconnu) reste réservé : chaque édition de son propriétaire
 *   renouvelle 30 min, et seule la fin du bail le libère (voulu, testé : rien ne prouve qu'il est
 *   sauvegardé ailleurs).
 *
 * - un lot de plan FINI cède ses baux aux fils de son plan (`cedeA`, `cederReservationsDuPlan`) : le
 *   lot suivant les reprend, un fil étranger reste refusé.
 *
 * Le bail, 30 min : un tour de chat sans signe de vie est coupé à 20 min (veilleur d'inactivité,
 * `main/chat/run-pilot-chat.ts`) ; un fil qui n'a plus touché le fichier depuis 30 min a fini son tour.
 *
 * Fonction AUTOPORTÉE : le hook PreToolUse des agents la sérialise telle quelle
 * (`garde-git-destructeur.ts`). Aucune référence extérieure, d'où le bail écrit en littéral dans la
 * signature — `BAIL_RESERVATION_MS` le redit pour les appelants, et le banc vérifie qu'ils concordent.
 *
 * OÙ LA RÈGLE S'APPLIQUE (un seul registre, `main/reservation-fichiers-app.ts`) :
 * - Edit, Write, MultiEdit, NotebookEdit de Claude et apply_patch de Codex : le contrôle lit
 *   le fil dans `reservation.json`. Codex confirme ses chemins après une écriture réussie ;
 * - la commande `edit_file` de l'app, pour TOUT modèle IA (`commands.ts`, `runTracedEditFile`) ;
 * - le `git commit` d'un agent Claude (`refusCommitReserve`, ci-dessous, même hook) ;
 * - le `git commit` lancé par la commande `run` de l'app, pour TOUT modèle IA (`commands.ts`,
 *   `refusCommitDeFichierReserve`).
 *
 * LIMITES CONNUES : une écriture par le terminal (`sed -i`, `>`) n'est ni vue ni bloquée ; les
 * outils d'édition sans contrôle (hors `edit_file`) ne réservent ni ne sont refusés ;
 * les chemins sont comparés tels quels, sans résoudre
 * un nom court Windows (forme 8.3, `NOMLON~1`) : une réservation posée sous un nom court ne se recoupe pas
 * avec la racine longue que rend git ; le hook n'existe qu'à partir du prochain lancement de l'app
 * (code du processus principal).
 */

export const BAIL_RESERVATION_MS = 30 * 60_000

/** Les fils qui peuvent reprendre ce bail : il n'est plus tenu que face aux autres. */
export type BailCede = { cedeA?: string[] }

export interface IoReservation {
  /** Codex vérifie avant la modification et ne la confirme qu'après son exécution. */
  correctif?: 'verification' | 'confirmation' | 'annulation'
  lancement?: string
  appel?: string
  actif?: (lancement: string) => boolean
  verrouiller?: (registre: string) => () => void
  /** Contenu du registre, ou `undefined` s'il n'existe pas encore. */
  lire: (chemin: string) => string | undefined
  ecrire: (chemin: string, texte: string) => void
  /** `true` = aucun changement non commité ; `false` = modifié ; `undefined` = inconnu (pas de git). */
  estPropre: (chemin: string) => boolean | undefined
}

// Le renommage atomique du JSON ne protège pas deux lectures suivies de deux réécritures : ce
// verrou les sérialise. Pas `node:sqlite` : les contrôles des agents tournent sous le `node` du
// poste, et Node 20 ne l'a pas (arrivé en 22.5, sans option en 22.13) — chaque modification d'agent
// était refusée. Le verrou est un fichier créé en exclusif, qui porte le pid de son détenteur : le
// même pour l'app (Node d'Electron) et pour les contrôles, sinon ils ne s'excluraient pas. Celui
// d'un processus mort (contrôle coupé à son délai) est repris aussitôt ; au-delà de 2 min, il est
// périmé même si son pid vit (pid réattribué, suppression ratée). Un détenteur vivant fait attendre
// 1 s, puis refuser.
// Comme la règle, cette fonction est recopiée telle quelle dans le script des agents.
export function verrouillerReservations(registre: string): () => void {
  const fs = process.getBuiltinModule('node:fs')
  const verrou = registre + '.verrou-processus'
  const pause = new Int32Array(new SharedArrayBuffer(4))
  const echeance = Date.now() + 1000
  for (;;) {
    const marque = `${process.pid} ${Date.now()} ${Math.random()}`
    try {
      fs.writeFileSync(verrou, marque, { flag: 'wx' })
      return () => {
        try {
          if (fs.readFileSync(verrou, 'utf8') === marque) fs.unlinkSync(verrou)
        } catch {
          // Suppression ratée : la fin de ce processus, ou les 2 min, libèrent le verrou.
        }
      }
    } catch (erreur) {
      // Sous Windows, un nom en cours de suppression se refuse en EPERM : il sera libre au tour suivant.
      if (!['EEXIST', 'EPERM', 'EBUSY'].includes((erreur as NodeJS.ErrnoException).code ?? ''))
        throw erreur
    }
    let mort = false
    let detenteur = 'inconnu'
    try {
      const tenu = fs.readFileSync(verrou, 'utf8')
      const ageMs = Date.now() - fs.statSync(verrou).mtimeMs
      const pid = Number(tenu.split(' ')[0])
      if (pid > 0) detenteur = String(pid)
      if (ageMs > 120_000) mort = true
      // Créé mais pas encore écrit : au-delà de 5 s, son détenteur est mort entre les deux.
      else if (!(pid > 0)) mort = ageMs > 5000
      else
        try {
          process.kill(pid, 0)
        } catch (erreur) {
          mort = (erreur as NodeJS.ErrnoException).code === 'ESRCH'
        }
      if (mort) {
        // Écarté sous un nom unique, puis relu : si un autre venait de le reprendre, ce verrou
        // neuf est remis en place au lieu d'être effacé.
        const ecarte = `${verrou}.${process.pid}.${Math.random()}`
        fs.renameSync(verrou, ecarte)
        if (fs.readFileSync(ecarte, 'utf8') !== tenu) {
          try {
            fs.linkSync(ecarte, verrou)
          } catch {
            // Repris par un troisième entre-temps : c'est le sien qui compte.
          }
        }
        fs.unlinkSync(ecarte)
      }
    } catch (erreur) {
      if ((erreur as NodeJS.ErrnoException).code !== 'ENOENT') throw erreur
    }
    if (mort) continue
    if (Date.now() >= echeance)
      throw new Error(`Registre des réservations occupé (processus ${detenteur}, ${verrou})`)
    Atomics.wait(pause, 0, 0, 20)
  }
}

export function reserverOuRefuser(
  io: IoReservation,
  // `geste` : la commande qui attend ce fichier (`attente-fichier-reserve.ts`), recopiée dans le refus.
  conf: { fil: string; registre: string; geste?: (chemin: string) => string | undefined },
  cibles: string | readonly string[],
  maintenant: number,
  windows: boolean,
  bailMs = 1_800_000
): string | undefined {
  // `attribue` : remis au premier de la file d'attente, pas encore modifié.
  type Bail = { fil: string; at: number; lancement?: string; appel?: string; attribue?: number }
  const provisoire = conf.registre + '.en-cours'
  function lire(chemin: string): Record<string, Bail> {
    const baux: Record<string, Bail> = Object.create(null)
    const brut = io.lire(chemin)
    if (!brut) return baux
    const lu = JSON.parse(brut)
    if (!lu || typeof lu !== 'object' || Array.isArray(lu)) throw new Error('Registre invalide')
    for (const [cle, v] of Object.entries(lu as Record<string, Bail>)) {
      if (
        !v ||
        typeof v.fil !== 'string' ||
        typeof v.at !== 'number' ||
        maintenant - v.at >= bailMs
      )
        continue
      // Un refus d'un autre contrôle peut ne produire aucun retour de Codex. Le dossier
      // temporaire du lancement disparaît à sa fin, y compris après une interruption.
      if (v.lancement && io.actif && !io.actif(v.lancement)) continue
      baux[cle] = v
    }
    return baux
  }
  const attendre = (chemin: string): string => {
    const commande = conf.geste?.(chemin)
    return commande
      ? `Rien d'autre à faire en attendant ? Pas de sleep : lance au premier plan ${commande} — elle rend la main dès que le fichier est libre et te le garde. `
      : ''
  }
  let liberer: (() => void) | undefined
  try {
    liberer = io.verrouiller?.(conf.registre)
    const attentes = lire(provisoire)
    let suivant: Record<string, Bail>
    try {
      suivant = lire(conf.registre)
    } catch {
      // Compatibilité avec les anciens registres coupés en cours d'écriture.
      suivant = Object.create(null)
    }
    for (const chemin of typeof cibles === 'string' ? [cibles] : cibles) {
      const normalise = chemin.replace(/\\/g, '/').replace(/\/+$/, '')
      const cle = windows ? normalise.toLowerCase() : normalise
      const attente = attentes[cle]
      if (io.correctif === 'confirmation' || io.correctif === 'annulation') {
        // Git voit déjà les nouvelles lignes. Seul l'accord de CET appel fait foi ici.
        if (
          attente?.fil !== conf.fil ||
          attente.lancement !== io.lancement ||
          attente.appel !== io.appel
        )
          return `Aucun accord en cours pour cet appel de ${conf.fil} (${chemin}).`
        delete attentes[cle]
        if (io.correctif === 'confirmation') suivant[cle] = { fil: conf.fil, at: maintenant }
        continue
      }
      if (attente && attente.fil !== conf.fil)
        return `Fichier réservé par ${attente.fil} : une modification est en cours (${chemin}). ${attendre(chemin)}`.trim()
      const entree = suivant[cle]
      if (
        !entree ||
        entree.fil === conf.fil ||
        (entree as BailCede).cedeA?.includes(conf.fil) ||
        io.estPropre(chemin) === true
      ) {
        const bail = { fil: conf.fil, at: maintenant }
        if (io.correctif === 'verification')
          attentes[cle] = { ...bail, lancement: io.lancement, appel: io.appel }
        else suivant[cle] = bail
        continue
      }
      const ilYA = Math.max(0, Math.round((maintenant - entree.at) / 60_000))
      const reste = Math.max(1, Math.ceil((entree.at + bailMs - maintenant) / 60_000))
      return (
        `Fichier réservé par ${entree.fil} : ` +
        (entree.attribue
          ? `ce fil l'attendait et vient de le recevoir (${chemin}). `
          : `ce fil l'a modifié il y a ${ilYA} min et son travail n'est pas encore commité (${chemin}). `) +
        `Deux fils sur le même fichier non commité, c'est une publication bloquée pour les deux. ` +
        `Travaille sur un autre fichier : la réservation tombe dès que ${entree.fil} commite ce fichier, ou dans ${reste} min sans nouvelle édition de sa part. ` +
        attendre(chemin) +
        `Si ce fichier est indispensable à ta tâche, dis-le à l'utilisateur en nommant ${entree.fil}. ` +
        // L'utilisateur recopiait le message d'un fil à l'autre (26 refus en deux jours).
        // « Si tu en disposes » : un agent d'étape de run n'a pas les outils de l'app.
        `Si tu disposes de l'outil ecrire_a_un_fil, écris-lui directement avec l'outil ecrire_a_un_fil (destinataire ${entree.fil}).`
      )
    }
    // Rien n'est écrit tant que toutes les cibles ne sont pas acceptées. L'accord reste
    // opposable aux autres fils jusqu'à l'enregistrement de la modification effective.
    if (!io.correctif || io.correctif === 'confirmation') {
      try {
        io.ecrire(conf.registre, JSON.stringify(suivant))
      } catch (erreur) {
        if (io.correctif) throw erreur
        // Les éditions directes conservent le comportement historique de Claude.
      }
    }
    if (io.correctif) io.ecrire(provisoire, JSON.stringify(attentes))
    return undefined
  } catch (erreur) {
    return `Impossible de réserver les fichiers de ${conf.fil} : ${String(erreur)}`
  } finally {
    liberer?.()
  }
}

export interface IoCommitReserve {
  lire: (chemin: string) => string | undefined
  /** `true` = aucun changement non commité ; `false` = modifié ; `undefined` = inconnu. */
  estPropre: (chemin: string) => boolean | undefined
  /** `true` = le fichier a des changements déjà dans l'index (partagé entre les fils). */
  estIndexe: (chemin: string) => boolean | undefined
  /** Racine du dépôt git qui contient `dossier`, ou `undefined` hors dépôt. */
  racineDepot: (dossier: string) => string | undefined
}

/**
 * LE `git commit` D'UN AGENT CONSULTE LE REGISTRE (objection du contrôle final).
 *
 * L'index git est partagé par tous les fils du même dossier : un `git commit -am`, un `git add -A`
 * ou un fichier déjà indexé par un autre fil emporte son travail sous un autre nom — les demi-commits
 * qui ont cassé `main` (a8ffac96, 99190044). Le commit est refusé, en nommant le fil propriétaire,
 * quand il EMPORTERAIT un fichier qu'un autre fil tient encore (bail en cours, fichier modifié),
 * dans le MÊME dépôt que celui du commit.
 *
 * « Emporter » = un balayage (`commit -a`/`--all`, `git add -A`/`--all`/`-u`/`.`), le fichier NOMMÉ
 * dans la commande, ou le fichier déjà indexé quand le commit ne nomme pas ses chemins (`-- …`).
 * Un commit `git commit -m … -- <mes chemins>` n'emporte que ces chemins : il passe.
 *
 * Fonction AUTOPORTÉE, sérialisée telle quelle dans le hook (`garde-git-destructeur.ts`).
 * LIMITE : le dépôt visé se lit dans `git -C`, le dernier `cd` avant le commit, sinon le dossier
 * courant de l'agent ; un dépôt visé autrement (variable, sous-shell) n'est pas vu.
 */
export function refusCommitReserve(
  io: IoCommitReserve,
  conf: { fil: string; registre: string },
  commande: string,
  cwd: string,
  maintenant: number,
  windows: boolean,
  bailMs = 1_800_000
): string | undefined {
  // Les textes entre guillemets (messages de commit) ne portent pas d'option : « -a » y est du texte.
  const sansTextes = commande.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')
  const OPTION_GIT = '(?:\\s+(?:-C\\s+\\S+|-c\\s+\\S+|--?[A-Za-z][\\w-]*(?:=\\S+)?))*'
  if (
    !new RegExp('(?:^|[\\s;&|(])git' + OPTION_GIT + '\\s+commit(?=\\s|$|[;&|)])').test(sansTextes)
  )
    return undefined
  let registre: Record<string, { fil?: unknown; at?: unknown }> = {}
  try {
    const brut = io.lire(conf.registre)
    const lu: unknown = brut ? JSON.parse(brut) : {}
    if (lu && typeof lu === 'object' && !Array.isArray(lu)) registre = lu as typeof registre
  } catch {
    return undefined
  }
  const tenus = Object.entries(registre).filter(
    ([, v]) =>
      v &&
      typeof v.fil === 'string' &&
      v.fil !== conf.fil &&
      !(v as BailCede).cedeA?.includes(conf.fil) &&
      typeof v.at === 'number' &&
      maintenant - v.at < bailMs
  ) as [string, { fil: string; at: number }][]
  if (!tenus.length) return undefined
  const norme = (p: string): string => {
    const n = p.replace(/\\/g, '/').replace(/\/+$/, '')
    return windows ? n.toLowerCase() : n
  }
  // Dépôt visé : `git -C <p> … commit`, sinon le dernier `cd <p>` avant le commit, sinon le dossier courant.
  const chemin = '(?:"([^"]*)"|\'([^\']*)\'|([^\\s;&|]+))'
  const avecC = new RegExp(
    '(?:^|[\\s;&|(])git(?:\\s+-c\\s+\\S+)*\\s+-C\\s+' + chemin + OPTION_GIT + '\\s+commit\\b'
  ).exec(commande)
  let base = avecC ? (avecC[1] ?? avecC[2] ?? avecC[3]) : undefined
  if (!base) {
    const fin = commande.search(/\bcommit\b/)
    const cd = new RegExp('(?:^|[;&|(]\\s*)cd\\s+' + chemin, 'g')
    let m: RegExpExecArray | null
    while ((m = cd.exec(commande)) && m.index < fin) base = m[1] ?? m[2] ?? m[3]
  }
  const dossier = !base
    ? cwd
    : /^(?:[A-Za-z]:)?[\\/]/.test(base)
      ? base
      : cwd.replace(/[\\/]+$/, '') + '/' + base
  const racineBrute = io.racineDepot(dossier)
  if (!racineBrute) return undefined
  const racine = norme(racineBrute)
  const balaye =
    /\bcommit\b[^;&|]*?\s(?:--all|-[A-Za-z]*a[A-Za-z]*)(?=\s|$|[;&|)])/.test(sansTextes) ||
    /\bgit\s+add\b[^;&|]*?\s(?:-A|--all|-u|--update|\.|:\/|\*)(?=\s|$|[;&|)])/.test(sansTextes)
  const avecChemins = /\bcommit\b[^;&|]*\s--(?=\s|$)/.test(sansTextes)
  const texte = norme(commande)
  const cite = (cible: string): boolean => {
    for (let i = texte.indexOf(cible); i >= 0; i = texte.indexOf(cible, i + 1)) {
      const avant = i === 0 ? ' ' : texte[i - 1]
      const apres = texte[i + cible.length] ?? ' '
      const debutOk = /[\s"'=]/.test(avant) || (avant === '/' && texte.slice(i - 2, i) === './')
      if (debutOk && /[\s"';&|)]/.test(apres)) return true
    }
    return false
  }
  const emportes: { fichier: string; fil: string; ilYA: number }[] = []
  for (const [cle, entree] of tenus) {
    if (!cle.startsWith(racine + '/')) continue
    // Même préfixe ne veut pas dire même dépôt : une copie de travail vit DANS le dossier du dépôt.
    const racineDuFichier = io.racineDepot(cle.slice(0, cle.lastIndexOf('/')))
    if (!racineDuFichier || norme(racineDuFichier) !== racine) continue
    // Un commit ne se refuse que sur un fichier qu'on SAIT modifié : un état inconnu laisse passer.
    if (io.estPropre(cle) !== false) continue
    const relatif = cle.slice(racine.length + 1)
    if (balaye || cite(relatif) || cite(cle) || (!avecChemins && io.estIndexe(cle) === true)) {
      const ilYA = Math.max(0, Math.round((maintenant - entree.at) / 60_000))
      emportes.push({ fichier: relatif, fil: entree.fil, ilYA })
    }
  }
  if (!emportes.length) return undefined
  const fils = [...new Set(emportes.map((e) => e.fil))].join(', ')
  const liste = emportes
    .map((e) => `${e.fichier} (réservé par ${e.fil}, modifié il y a ${e.ilYA} min)`)
    .join(' ; ')
  return (
    `Commit refusé : il emporterait le travail non commité d'un autre fil — ${liste}. ` +
    `L'index git est partagé par tous les fils de ce dossier : commite seulement TES fichiers, nommés ` +
    `(git commit -m "…" -- <tes chemins>), sans -a, git add -A ni git add . ` +
    `Si ce fichier doit vraiment partir dans ton commit, dis-le à l'utilisateur en nommant ${fils}.`
  )
}
