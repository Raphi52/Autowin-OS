/**
 * CONTRÔLE DES TYPES d'un projet du dépôt (`node` ou `web`) avec TypeScript 7, le compilateur natif.
 *
 *     npm run typecheck                     les deux projets
 *     node scripts/typecheck.mjs node|web   un seul
 *
 * DEUX TYPESCRIPT : le paquet `typescript` reste en 5.9 parce que le lint et les scripts qui lisent
 * l'arbre syntaxique importent son API JavaScript, que la 7 ne fournit plus. La 7 vit à côté sous
 * l'alias `typescript-7` et ne sert qu'ici.
 *
 * REPLI SUR LA 5.9, annoncé à l'écran : `node_modules` ne se modifie pas pendant que l'app tourne
 * (scripts/garde-npm-modules.mjs), c'est le lanceur qui installe au démarrage suivant. Entre les
 * deux, le contrôle doit rester possible : plus lent, mais complet.
 *
 * UN SEUL TYPAGE À LA FOIS sur le poste (`FILE_DU_TYPAGE`, scripts/places-de-tests.mjs).
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FILE_DU_TYPAGE, prendreUnePlace } from './places-de-tests.mjs'

export const PROJETS = ['node', 'web']

/** Cœurs laissés à TypeScript 7 : sans borne il les prend tous, pour 1 s gagnée sur 5. */
const COEURS = '3'

/** L'environnement du typage ; un `GOMAXPROCS` déjà réglé est respecté. */
export function environnementDeTypage(env) {
  return { ...env, GOMAXPROCS: env.GOMAXPROCS || COEURS }
}

/** Arguments à donner à `node` pour contrôler `projet`, et la version servie. */
export function commandeDeTypage(projet, racine, existe = existsSync) {
  if (!PROJETS.includes(projet)) {
    throw new Error(`Projet inconnu : « ${projet ?? ''} ». Attendu : ${PROJETS.join(' ou ')}.`)
  }
  const options = ['--noEmit', '-p', `tsconfig.${projet}.json`, '--composite', 'false']
  const natif = join(racine, 'node_modules', 'typescript-7', 'bin', 'tsc')
  if (existe(natif)) return { version: 7, args: [natif, ...options] }
  const ancien = join(racine, 'node_modules', 'typescript', 'bin', 'tsc')
  // 6 Go : la 5.9 tombe à court de mémoire sur ce dépôt avec le tas par défaut.
  return { version: 5, args: ['--max-old-space-size=6144', ancien, ...options] }
}

async function principal() {
  const racine = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  let commande
  try {
    commande = commandeDeTypage(process.argv[2], racine)
  } catch (erreur) {
    console.error(erreur.message)
    return 2
  }
  if (commande.version === 5) {
    console.log(
      'TypeScript 7 absent de node_modules : contrôle par la 5.9, plus lent. Il s’installe au prochain démarrage d’Autowin.'
    )
  }
  const place = await prendreUnePlace({
    ...FILE_DU_TYPAGE,
    cibles: [`typage ${process.argv[2]}`]
  })
  const fin = spawnSync(process.execPath, commande.args, {
    cwd: racine,
    stdio: 'inherit',
    env: environnementDeTypage(process.env)
  })
  await place.liberer()
  if (fin.error) console.error(fin.error.message)
  return fin.status ?? 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await principal()
}
