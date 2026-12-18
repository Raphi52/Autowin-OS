// Empaquette une scène 3D de /draft écrite en modules en un script seul, posé dans le champ `scene3d` d'un propositions.json.
//
//   node scripts/draft-scene3d.mjs <scene.js> --propositions <propositions.json> [--alias nom=chemin]… [--sans-minifier]
//   node scripts/draft-scene3d.mjs <scene.js> --out <scene.bundle.js>
//
// Pourquoi : la page du carrousel (scripts/draft-carrousel.mjs) charge déjà THREE et OrbitControls, puis exécute `scene3d` tel
// quel, sans import. Une scène qui reprend les VRAIS objets d'un projet (ses matières, ses textures dessinées) importe pourtant
// `three` et des fichiers TypeScript du projet : on les reliait chaque fois par un build.mjs écrit à la main (neuf versions d'un
// même fil). Ici, esbuild relie le tout ; `three` pointe sur window.THREE ; chaque `--alias nom=chemin` résout `import … from 'nom'`
// vers un fichier, par exemple les objets 3D d'une autre application. Le résultat passe les mêmes refus que le carrousel :
// aucun « </script », aucune ligne en ```, et l'appel à autowin.surChoix qui fait suivre la proposition affichée.

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)

/** Les `--alias nom=chemin` de la ligne de commande, dans l'ordre. */
export function lireAlias(args) {
  const alias = {}
  args.forEach((a, i) => {
    if (a !== '--alias') return
    const [nom, ...reste] = String(args[i + 1] ?? '').split('=')
    if (!nom || reste.length === 0)
      throw new Error(`--alias attend nom=chemin, reçu « ${args[i + 1] ?? ''} »`)
    alias[nom] = reste.join('=')
  })
  return alias
}

/** Relie la scène et ses modules en un script IIFE prêt pour `scene3d`. */
export async function empaqueterScene(entree, { alias = {}, minifier = true } = {}) {
  const { build } = require('esbuild')
  const resultat = await build({
    entryPoints: [resolve(entree)],
    bundle: true,
    write: false,
    format: 'iife',
    minify: minifier,
    target: 'chrome130',
    charset: 'utf8',
    logLevel: 'error',
    plugins: [
      {
        name: 'scene3d',
        setup(b) {
          b.onResolve({ filter: /^three$/ }, () => ({ path: 'three', namespace: 'three-global' }))
          b.onLoad({ filter: /.*/, namespace: 'three-global' }, () => ({
            contents: 'module.exports = window.THREE'
          }))
          for (const [nom, chemin] of Object.entries(alias)) {
            const motif = new RegExp(`^${nom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
            b.onResolve({ filter: motif }, () => ({ path: resolve(chemin) }))
          }
        }
      }
    ]
  })
  // « </script » fermerait le script de la page ; une ligne qui commence par ``` fermerait la clôture du bloc dans le fil.
  // « \` » vaut « ` » dans un gabarit, une chaîne ou une expression régulière : le sens ne change pas.
  const code = resultat.outputFiles[0].text
    .replace(/<\/script/gi, '<\\/script')
    .replace(/^(\s*)(`{3,})/gm, (_, blanc, ticks) => blanc + ticks.replace(/`/g, '\\`'))
  if (!/\bautowin\.surChoix\s*\(/.test(code))
    throw new Error(
      'la scène doit suivre la proposition affichée : autowin.surChoix((n) => …) introuvable'
    )
  return code
}

export async function main(args) {
  const entree = args.find(
    (a, i) => !a.startsWith('--') && !['--alias', '--propositions', '--out'].includes(args[i - 1])
  )
  if (!entree) {
    console.error(
      'usage : node scripts/draft-scene3d.mjs <scene.js> (--propositions <p.json> | --out <fichier.js>) [--alias nom=chemin]…'
    )
    process.exitCode = 2
    return
  }
  const valeur = (option) => {
    const i = args.indexOf(option)
    return i < 0 ? null : args[i + 1]
  }
  const code = await empaqueterScene(entree, {
    alias: lireAlias(args),
    minifier: !args.includes('--sans-minifier')
  })
  const propositions = valeur('--propositions'),
    sortie = valeur('--out')
  if (propositions) {
    const spec = JSON.parse(readFileSync(propositions, 'utf8'))
    spec.scene3d = code
    writeFileSync(propositions, JSON.stringify(spec))
  }
  if (sortie) writeFileSync(sortie, code)
  if (!propositions && !sortie) process.stdout.write(code)
  else
    console.log(
      `scene3d : ${code.length} octets${propositions ? ` → ${propositions}` : ''}${sortie ? ` → ${sortie}` : ''}`
    )
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(String(e?.message ?? e))
    process.exitCode = 1
  })
}
