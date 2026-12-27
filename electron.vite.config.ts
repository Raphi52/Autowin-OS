import { resolve } from 'path'
import { execSync } from 'node:child_process'
import { defineConfig, type UserConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { pluginScene3d } from './src/renderer/scene-3d/page-scene-3d.mjs'
import { pluginArchiveCartesGels } from './scripts/gels-cartes-archive.mjs'
import { tailleDesTextes } from './scripts/taille-des-textes.mjs'
import { pluginInterfaceCompilee } from './scripts/interface-compilee.mjs'
import { moteurDejaCompile, pluginManifesteMoteur } from './scripts/moteur-compile.mjs'

/**
 * IDENTITE DE BUILD, injectee au build et affichee en bas a gauche de l'app.
 *
 * L'utilisateur ne savait pas quelle version il lançait (« ca lance une vieille version sans le
 * dire »). Le NOMBRE DE COMMITS (`git rev-list --count HEAD`) est le seul compteur qui INCREMENTE
 * tout seul : +1 a chaque commit, monotone, et il mappe l'historique — « build 2481 » est toujours
 * plus recent que « build 2480 ». Le SHA court leve toute ambiguite. Toute panne git (CI, hors depot)
 * retombe sur des valeurs neutres plutot que de casser le build.
 */
function identiteBuild(): { nombre: string; sha: string } {
  const git = (args: string): string => {
    try {
      return execSync(`git ${args}`, { cwd: resolve('.'), stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim()
    } catch {
      return ''
    }
  }
  return {
    nombre: git('rev-list --count HEAD') || '0',
    sha: git('rev-parse --short HEAD') || 'nogit'
  }
}

const build = identiteBuild()
// UNE instance pour les deux cibles : le manifeste ne s'écrit que lorsque les deux sont compilées.
const manifesteMoteur = pluginManifesteMoteur({ racine: resolve('.') })

/**
 * Un hook peut en appeler un autre sans que son module exporte de composant. Dans ce cas
 * @vitejs/plugin-react laisse les appels $RefreshSig$ des .tsx reliés à la fonction vide du
 * préambule et n'en produit aucun en .ts. React réutiliserait alors l'ancien état du chat
 * même après l'ajout d'un hook dans le fil. Laisser Vite remonter jusqu'au composant parent.
 */
const signaturesDesHooks: Plugin = {
  name: 'autowin:signatures-hooks',
  apply: 'serve',
  async transform(code, id, options) {
    const config = this.environment.config
    if (config.isProduction || config.server.hmr === false) return
    if (options?.ssr || !/\/src\/renderer\/src\/.*\.tsx?$/.test(id)) return
    if (code.includes('function $RefreshSig$(')) return
    let map: import('@babel/core').BabelFileResult['map']
    if (id.endsWith('.ts') && /\b(?:function|const)\s+use[A-Z]/.test(code)) {
      const { transformAsync } = await import('@babel/core')
      const resultat = await transformAsync(code, {
        filename: id,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        plugins: [['react-refresh/babel', { skipEnvCheck: true }]]
      })
      if (!resultat?.code) return
      code = resultat.code
      map = resultat.map
    }
    if (!code.includes('$RefreshSig$(')) return
    return {
      code:
        code +
        '\nimport { createSignatureFunctionForTransform as $RefreshSig$ } from "/@react-refresh"\n',
      map: map ?? null
    }
  }
}

export const configuration: UserConfig = {
  main: {
    plugins: [manifesteMoteur],
    build: {
      /*
       * LES CARTES DE SOURCES, POUR QUE LE JOURNAL DES GELS NOMME UN FICHIER QUI EXISTE.
       *
       * Mesure du 2026-09-12 : 46 des 60 blocages non attribues portaient bien leur appelant, mais
       * en coordonnees de build (`chunks/worktree-manager-C3-Z8-U7.js:494:39`) — une ligne qu'aucun
       * fichier du depot ne contient. Sans carte, la capture de l'appelant ne fait economiser
       * aucune fouille. Les `.map` restent a cote du bundle et ne changent rien a l'execution.
       */
      sourcemap: true,
      rollupOptions: {
        /*
         * ET ON LES GARDE APRES LA CONSTRUCTION SUIVANTE (conv-1055, 2026-10-22). Chaque build
         * reecrit ces `.map` : un gel d'hier pointait vers un morceau disparu et restait
         * « (non resolu) ». Le greffon archive les cartes de CE bundle hors de `out/`, datees, pour
         * que `scripts/gels-classement.mjs` retrouve celles du code qui tournait au moment du gel.
         */
        plugins: [pluginArchiveCartesGels()],
        input: {
          index: resolve('src/main/index.ts'),
          'brain-worker': resolve('src/main/viz/brain-worker.ts'),
          'worktree-operation-worker': resolve('src/main/store/worktree-operation-worker.ts'),
          'audit-depot-worker': resolve('src/main/veille/audit-depot-worker.ts'),
          'timeline-worker': resolve('src/main/activity/timeline-worker.ts'),
          'agy-acp-relais': resolve('src/main/providers/agy-acp-relais.ts')
        },
        output: { entryFileNames: '[name].js' }
      }
    }
  },
  preload: { plugins: [manifesteMoteur] },
  renderer: {
    // Un cache par copie de travail : elles partagent toutes `node_modules` (un lien), et le cache par
    // défaut y vit. Une copie remplaçait celui de l'app ouverte. Le chemin garde `node_modules` : le
    // greffon React y reconnaît les dépendances.
    cacheDir: resolve('.autowin-data/vite/node_modules/.vite'),
    // Remplacement litteral au build : le renderer ne peut pas lire git, on lui grave l'identite ici.
    define: {
      __BUILD_NUMBER__: JSON.stringify(build.nombre),
      __BUILD_SHA__: JSON.stringify(build.sha)
    },
    // Les animaux de la ville, embarqués par `?inline` (src/renderer/src/ville/ville-animaux.ts).
    assetsInclude: ['**/quartier/volumes/*.bin'],
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    // Chaque taille de police suit la jauge des réglages d'apparence (`--taille-texte`).
    css: { postcss: { plugins: [tailleDesTextes()] } },
    // `scene-3d.html` et `page-interactive.html` : les pages isolees ou tournent les blocs ```threejs
    // (Bloc3D.tsx) et ```html-interactif (BlocHtmlInteractif.tsx) du fil — la seconde sans moteur 3D.
    plugins: [
      react(),
      signaturesDesHooks,
      pluginScene3d({ dossier: resolve('src/renderer/scene-3d') }),
      // L'app s'ouvre sur l'interface déjà construite quand elle correspond aux sources.
      pluginInterfaceCompilee({ racine: resolve('.'), identite: build })
    ]
  }
}

// electron-vite ne compile que les cibles présentes : un moteur prouvé à jour n'est pas recompilé, même
// par un `npm run dev` tapé à la main. Une vraie compilation (`build`) les garde toujours.
export default defineConfig(({ command }) =>
  command === 'serve' && moteurDejaCompile({ racine: resolve('.') })
    ? { renderer: configuration.renderer }
    : configuration
)
