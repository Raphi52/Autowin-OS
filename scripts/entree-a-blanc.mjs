#!/usr/bin/env node
/**
 * ENTRÉE À BLANC d'une copie de fil dans main : dit AVANT la fin du tour si la porte refusera l'envoi
 * (« ⛔ Envoi refusé »), sans rien écrire dans le dossier partagé ni dans la copie.
 *
 * Rejoue le calcul de la porte (src/main/copies/copie-de-tache.ts, preparerLaFusion) :
 *  - le point de départ est la BASE DU FIL (refs/autowin/base-de-fil/<fil>), pas le HEAD de la copie : après une
 *    entrée, la base avance alors que le HEAD de la copie reste en arrière (constaté sur conv-2032 le 20/11/2026 :
 *    un essai fait depuis HEAD annonçait 3 conflits, la porte n'en voyait aucun) ;
 *  - une copie posée sur main par l'agent (sa tête sur un commit de main, les fichiers de main avec elle) : la
 *    base la suit, comme `recalerLaBaseSurLaCopie` (src/main/git/copie-du-fil-a-jour.ts) avant la porte ;
 *  - l'arbre de la copie = son index + tous ses fichiers (`add -A` sur une copie de l'index) ;
 *  - fusion à trois voies (`merge-tree --merge-base=<base>`) avec la tête du dossier partagé ;
 *  - un fichier visé modifié et non commité dans le dossier partagé bloque, sauf s'il porte déjà le résultat, ou le
 *    brouillon intact que le tour y avait laissé avant sa copie (la porte le remplace) ;
 *    il est nommé aussi à côté d'un conflit, qui le cacherait.
 * Les seuls objets écrits sont l'arbre et le commit de passage, hors de toute branche (ramassés par git gc).
 *
 * Usage : node scripts/entree-a-blanc.mjs <copie du fil> [--tests] [--fil conv-NNNN] [--depot <dossier partagé>]
 *   --tests : rejoue aussi le typage et les tests de l'app sur ce que la copie apporte (plusieurs minutes), par son
 *             propre code : c'est elle qui choisit les tests, dont ceux qui CITENT un fichier sans l'importer. Le
 *             2026-12-16, un « code 0 » sans eux a été suivi d'un refus pour un test qu'une sélection à la main
 *             n'avait pas pris. Ce qui est jugé est l'arbre RÉUNI avec main, comme à la porte : une feuille générée
 *             refaite dans une copie en retard y est périmée, alors que la copie seule est verte.
 *   --fil   : par défaut le nom du dossier de la copie (copies-de-taches/conv-2032 → conv-2032)
 *   --depot : par défaut le dossier principal du dépôt (premier de `git worktree list`)
 * Codes : 0 = entrera (ou rien à entrer) · 1 = conflit · 2 = bloqué (base absente, fichier non commité) · 3 = usage
 *         · 4 = typage ou tests rouges, ou non vérifiables (avec --tests).
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const git = (cwd, args, env) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 << 20 })
const essai = (cwd, args) => {
  try {
    return git(cwd, args).trim() || null
  } catch {
    return null
  }
}

/** Le dossier principal d'un dépôt : la première entrée de `git worktree list`. */
export function dossierPrincipal(copie) {
  const premiere = git(copie, ['worktree', 'list', '--porcelain']).split(/\r?\n/u)[0] ?? ''
  return premiere.replace(/^worktree /u, '').trim()
}

/** L'arbre que la porte lira : l'index de la copie, complété de tous ses fichiers, sans toucher son vrai index. */
function arbreDeLaCopie(copie) {
  const temporaire = mkdtempSync(join(tmpdir(), 'entree-a-blanc-'))
  try {
    const index = join(temporaire, 'index')
    const vrai = resolve(copie, git(copie, ['rev-parse', '--git-path', 'index']).trim())
    if (existsSync(vrai)) copyFileSync(vrai, index)
    git(copie, ['add', '-A', '--', '.'], { GIT_INDEX_FILE: index })
    return git(copie, ['write-tree'], { GIT_INDEX_FILE: index }).trim()
  } finally {
    rmSync(temporaire, { recursive: true, force: true })
  }
}

const cheminsDuStatut = (sortie) => {
  const chemins = new Set()
  const champs = sortie.split('\0')
  for (let i = 0; i < champs.length; i++) {
    const champ = champs[i]
    if (champ.length < 4) continue
    chemins.add(champ.slice(3))
    if (champ[0] === 'R' || champ[0] === 'C') chemins.add(champs[++i]) // renommage : l'ancien nom suit
  }
  return chemins
}

/**
 * Le point de départ que la porte prendra : le commit de main où repose la copie s'il est plus récent que la base
 * et si la copie en porte vraiment les fichiers ; sinon la base. Une tête déplacée seule ne compte pas.
 */
function baseSuivie({ copie, base, main, arbre }) {
  const commun = (quoi) => essai(copie, ['merge-base', quoi, main])
  const tete = essai(copie, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  const surMain = tete && commun(tete)
  const depart = commun(base)
  if (!surMain || !depart || base === surMain) return base
  // Même point sur main : seule une photo du dossier partagé peut céder la place (`estUnePhoto`).
  const photo = /^(?:Autowin — photo du code|Base de )/u.test(essai(copie, ['log', '-1', '--format=%s', base]) ?? '')
  if (surMain === depart && (tete !== surMain || !photo)) return base
  if (commun(surMain) !== surMain || essai(copie, ['merge-base', depart, surMain]) !== depart) return base
  const changes = (de, vers) =>
    git(copie, ['diff', '--name-only', '--no-renames', '-z', de, vers]).split('\0').filter(Boolean)
  const dansLaCopie = new Set(changes(base, arbre))
  return changes(base, surMain).every((chemin) => dansLaCopie.has(chemin)) ? surMain : base
}

/** Les brouillons notés par la base (chemin → blob), comme `brouillonsNotes` de la porte. Note illisible : aucun. */
function brouillonsNotes(depot, base) {
  const cle = 'Brouillons-du-dossier-partage:'
  const ligne = git(depot, ['log', '-1', '--format=%B', base]).split(/\r?\n/u).find((l) => l.startsWith(cle))
  try {
    return new Map(Object.entries(JSON.parse(ligne?.slice(cle.length) ?? '{}') ?? {}))
  } catch {
    return new Map()
  }
}

/** Les fichiers visés, non commités dans le dossier partagé, que la porte ne saurait ni garder ni remplacer. */
function bloquantsDuPartage(depot, fichiers, arbre, base) {
  const brouillons = brouillonsNotes(depot, base)
  const sales = cheminsDuStatut(git(depot, ['status', '--porcelain=v1', '-z', '--untracked-files=all']))
  return fichiers.filter((chemin) => {
    if (!sales.has(chemin)) return false
    const blob = (revision) => essai(depot, ['rev-parse', '--verify', '-q', `${revision}:${chemin}`])
    const cible = blob(arbre)
    const surDisque = existsSync(join(depot, chemin)) ? essai(depot, ['hash-object', '--', chemin]) : null
    if (!cible) return true
    const brouillonIntact = brouillons.get(chemin) === surDisque && blob('') === blob('HEAD')
    return cible !== surDisque && !brouillonIntact
  })
}

/** Comme la porte (`ecartDeSeulsBrouillons`, copie-de-tache.ts) : main a encore la version d'avant la photo. */
function ecartDeSeulsBrouillons(depot, chemins, base, tete) {
  const sujet = git(depot, ['log', '-1', '--format=%s', base])
  if (!sujet.startsWith("Autowin — photo du code au début d'un tour") && !sujet.startsWith('Base de ')) return false
  return !git(depot, ['diff-tree', '-r', '--name-only', '-z', `${base}^`, tete, '--', ...chemins], {
    GIT_LITERAL_PATHSPECS: '1'
  })
}

/**
 * @returns {{ etat: 'entrera'|'deja-dans-la-branche'|'rien-a-entrer'|'conflit'|'bloque', fichiers: string[],
 *   enConflit?: string[], bloquants?: string[], base?: string, raison?: string, arbre?: string,
 *   arbreFusionne?: string }}
 */
export function entreeABlanc({ copie, fil = basename(resolve(copie)), depot = dossierPrincipal(copie) }) {
  const posee = essai(depot, ['rev-parse', '--verify', '-q', `refs/autowin/base-de-fil/${fil}^{commit}`])
  if (!posee)
    return { etat: 'bloque', fichiers: [], raison: `aucune base posée pour ${fil} (refs/autowin/base-de-fil/${fil})` }
  const arbre = arbreDeLaCopie(copie)
  const tete = git(depot, ['rev-parse', 'HEAD']).trim()
  const base = baseSuivie({ copie, base: posee, main: tete, arbre })
  const arbreBase = git(depot, ['rev-parse', `${base}^{tree}`]).trim()
  const fichiers =
    arbre === arbreBase
      ? []
      : git(depot, ['diff-tree', '-r', '--name-only', '--no-renames', '-z', arbreBase, arbre]).split('\0').filter(Boolean)
  if (fichiers.length === 0) return { etat: 'rien-a-entrer', fichiers, base }

  const passage = git(depot, ['-c', 'commit.gpgsign=false', 'commit-tree', arbre, '-p', base, '-m', `Entrée à blanc de ${fil}`], {
    GIT_AUTHOR_NAME: 'entree-a-blanc', GIT_AUTHOR_EMAIL: 'autowin@localhost',
    GIT_COMMITTER_NAME: 'entree-a-blanc', GIT_COMMITTER_EMAIL: 'autowin@localhost'
  }).trim()
  let fusion
  try {
    fusion = git(depot, ['merge-tree', '--write-tree', '--name-only', `--merge-base=${base}`, tete, passage])
  } catch (erreur) {
    if (erreur.status !== 1 || typeof erreur.stdout !== 'string') throw erreur
    // Sortie de merge-tree en conflit : l'arbre, puis les fichiers en conflit, puis une ligne vide et les messages.
    const lignes = erreur.stdout.split(/\r?\n/u)
    const fin = lignes.indexOf('', 1)
    const enConflit = [...new Set(lignes.slice(1, fin === -1 ? undefined : fin).filter(Boolean))]
    const bloquants = bloquantsDuPartage(depot, fichiers, arbre, base)
    if (enConflit.every((f) => bloquants.includes(f)) && ecartDeSeulsBrouillons(depot, enConflit, base, tete))
      return {
        etat: 'bloque', fichiers, bloquants, base,
        raison: 'la copie est partie de brouillons pas encore commités dans le dossier partagé ; main n’a rien changé à ces lignes'
      }
    return { etat: 'conflit', fichiers, enConflit, ...(bloquants.length ? { bloquants } : {}), base }
  }
  const arbreFusionne = fusion.split(/\r?\n/u)[0].trim()
  if (arbreFusionne === git(depot, ['rev-parse', `${tete}^{tree}`]).trim())
    return { etat: 'deja-dans-la-branche', fichiers, base }

  const bloquants = bloquantsDuPartage(depot, fichiers, arbreFusionne, base)
  if (bloquants.length > 0)
    return { etat: 'bloque', fichiers, bloquants, base, raison: 'modifié et non commité dans le dossier partagé' }
  return { etat: 'entrera', fichiers, base, arbre, arbreFusionne }
}

/**
 * Le contrôle que l'app jouera sur `fichiers` avant l'envoi, par son propre code (`controleDeLaFusion`) : une copie
 * propre de la tête de main, l'arbre fusionné posé dessus, puis le typage et les tests qui les concernent.
 * @returns {Promise<{ refus?: string, testsJoues?: number, testsEnEchec?: string[] }>}
 */
export async function controleAvantEnvoi({ copie, depot, fichiers, arbre, arbreFusionne }) {
  // Même chargement que `node --import tsx`. `tsImport` ajoute `?namespace=…` aux adresses, et Node 24 cherche alors un
  // fichier de ce nom au premier import sans extension (ERR_MODULE_NOT_FOUND).
  await import('tsx')
  // Node 20 range tout sous `default` ; Node 24 l'y met aussi, à côté des noms : `default` vaut pour les deux.
  const charger = async (module) => (await import(new URL(`../src/main/${module}.ts`, import.meta.url).href)).default
  const tests = await charger('commands/verification-avant-publication')
  const { spawnVerify } = await charger('commands/verification')
  const { typerCeQuiPart, typeurTsc } = await charger('verify/typage-avant-publication')
  const { controleDeLaFusion } = await charger('chat/chat-turn-publication')
  // Les deux méthodes du bus de l'app que ce contrôle lit ; le reste du bus demande l'app ouverte.
  const bus = {
    mesurerAvecRapport: (...args) => tests.mesurerAvecRapport(bus, ...args),
    spawnVerify: (...args) => spawnVerify(bus, ...args)
  }
  let testsJoues, testsEnEchec
  const { controler } = controleDeLaFusion(
    {
      conversationId: basename(copie),
      turnId: 'entree-a-blanc',
      typerAvantPublication: (repo, liste, ouvrirCopie, appliquer) =>
        typerCeQuiPart({ repo, fichiers: liste, ouvrirCopie, appliquer, typer: typeurTsc(process.execPath) }),
      verifierAvantPublication: async (racine, liste) => {
        const verification = await tests.verifierAvantPublication(bus, racine, liste)
        ;({ testsJoues, testsEnEchec } = verification)
        return verification
      }
    },
    copie,
    depot,
    async (args, cwd, options) => git(cwd, args, options?.env)
  )
  const refus = await controler(arbreFusionne, fichiers, arbre)
  return { refus, testsJoues, testsEnEchec }
}

const CODES = { entrera: 0, 'deja-dans-la-branche': 0, 'rien-a-entrer': 0, conflit: 1, bloque: 2 }

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2)
  const option = (nom) => {
    const i = args.indexOf(nom)
    return i === -1 ? undefined : args.splice(i, 2)[1]
  }
  const drapeau = args.indexOf('--tests')
  const avecTests = drapeau !== -1
  if (avecTests) args.splice(drapeau, 1)
  const fil = option('--fil')
  const depot = option('--depot')
  const copie = args[0]
  if (!copie || !existsSync(copie)) {
    console.error('Usage : node scripts/entree-a-blanc.mjs <copie du fil> [--tests] [--fil conv-NNNN] [--depot <dossier partagé>]')
    process.exit(3)
  }
  const partage = depot ?? dossierPrincipal(copie)
  const r = entreeABlanc({ copie, depot: partage, ...(fil ? { fil } : {}) })
  const libelle = {
    entrera: `ENTRERA sans conflit${avecTests ? '' : ' — tests NON joués : un test rouge refusera encore l’envoi (--tests les rejoue)'}`,
    'deja-dans-la-branche': 'déjà dans la branche : rien ne sera ajouté',
    'rien-a-entrer': 'rien à entrer',
    conflit: `CONFLIT sur ${r.enConflit?.join(', ')}${
      r.bloquants ? ` ; AUSSI modifié et non commité dans le dossier partagé : ${r.bloquants.join(', ')}` : ''
    }`,
    bloque: `BLOQUÉ : ${r.raison}${r.bloquants ? ` (${r.bloquants.join(', ')})` : ''}`
  }[r.etat]
  console.log(`${libelle}${r.base ? ` — base du fil ${r.base.slice(0, 9)}` : ''}`)
  if (r.fichiers.length) console.log(`fichiers apportés : ${r.fichiers.join(', ')}`)
  if (avecTests && r.etat === 'entrera') {
    const { refus, testsJoues, testsEnEchec } = await controleAvantEnvoi({ ...r, copie: resolve(copie), depot: resolve(partage) })
    // Sans ces noms, « 1 suite rouge » ne dit pas laquelle relancer (conv-3190, 25/12/2026).
    const rouges = testsEnEchec?.length ? ` — ${testsEnEchec.join(', ')}` : ''
    console.log(refus ? `CONTRÔLE REFUSÉ : ${refus}${rouges}` : `CONTRÔLE VERT${testsJoues ? ` : ${testsJoues} tests joués` : ''}`)
    process.exit(refus ? 4 : 0)
  }
  process.exit(CODES[r.etat])
}
