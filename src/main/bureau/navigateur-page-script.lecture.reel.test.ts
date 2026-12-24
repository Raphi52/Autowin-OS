// @vitest-environment node
/*
 * LIRE CE QUE L'UTILISATEUR VOIT — dans un vrai navigateur.
 *
 * Défauts mesurés sur un site marchand : le bandeau cookies vivait dans une racine d'ombre, donc la
 * lecture ne le citait pas ; le clic sur « Ajouter au panier » tombait sur lui et l'outil disait
 * « Clic sur button « Ajouter au panier » » ; un bouton fait d'images sortait « button «  » » et ouvrait
 * le paiement. happy-dom ne calcule ni mise en page ni empilement : seul un vrai moteur de rendu dit
 * qui est devant. Le noyau tourne donc dans l'Electron du dépôt, dans le même monde isolé que l'app.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  appelPage,
  MONDE_ISOLE_NAVIGATEUR,
  type LocalisationPage,
  type NouveautesPage
} from './navigateur-page-script'
import type { InstantanePage } from '../../shared/navigateur'

const ICI = dirname(fileURLToPath(import.meta.url))
const RACINE = resolve(ICI, '../../..')
const dossier = mkdtempSync(join(tmpdir(), 'lecture-reelle-'))
const electron = createRequire(import.meta.url)(join(RACINE, 'node_modules/electron')) as string

afterAll(() => rmSync(dossier, { recursive: true, force: true }))

/** Une étape : du code joué dans la page, ou un appel du noyau dans son monde isolé. */
type Etape = { page: string } | { noyau: string }
interface Scenario {
  html: string
  etapes: Etape[]
}

const lire: Etape = { noyau: appelPage('instantane', [400, 30_000]) }
const viser = (cible: unknown): Etape => ({ noyau: appelPage('localiser', [cible, {}]) })

const TETE = `<!doctype html><meta charset="utf-8"><title>banc</title>
<style>body{margin:0;font:16px sans-serif}button{width:200px;height:40px;display:block;margin:10px}</style>`

/** La boutique : un bandeau cookies en racine d'ombre, voile compris, et un bouton fait d'images. */
const BOUTIQUE = `${TETE}
<h1>Parfum 150 ml</h1>
<button id="panier">Ajouter au panier</button>
<p>ou paiement express</p>
<button id="express"><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" width="30" height="20"
  data-nom="x"><svg width="30" height="20"><use href="/icones.svg#paypal"></use></svg></button>
<a id="compte" href="/mon-compte/connexion" style="display:block;width:40px;height:40px"></a>
<div id="total">Total 97,99 €</div>
<div id="bandeau"></div>
<script>
  const r = document.getElementById('bandeau').attachShadow({ mode: 'open' });
  r.innerHTML = '<style>.voile{position:fixed;inset:0;background:rgba(0,0,0,.5)}' +
    '.boite{position:fixed;left:200px;top:100px;width:400px;height:300px;background:#fff}</style>' +
    '<div class="voile"></div><div class="boite" role="dialog" aria-modal="true">' +
    '<h2>Informations sur le cookie</h2><p>Nous utilisons des cookies.</p>' +
    '<button id="refuser">Continuer sans accepter</button><button>Accepter tout</button></div>';
  r.getElementById('refuser').addEventListener('click', () => document.getElementById('bandeau').remove());
</script>`

/** Case dont le champ est caché sous un dessin : le clic au centre tombe sur le dessin, et c'est voulu. */
const CASE_DESSINEE = `${TETE}
<style>label{position:relative;display:block;width:200px;height:40px}
label input{position:absolute;inset:0;opacity:0;width:100%;height:100%}
label span{position:absolute;inset:0;background:#eee}</style>
<label><input type="radio" id="ml150"><span>150 ml</span></label>
<button id="suite">Suite</button>`

/** Application dont TOUT vit dans un conteneur fixe : ce n'est pas une fenêtre par-dessus la page. */
const APPLI_FIXE = `${TETE}
<a href="#contenu" style="position:absolute;left:-9999px">Aller au contenu</a>
<div style="position:fixed;inset:0;background:#fff"><button id="ok">Valider</button><p>Corps</p></div>`

/** Page à en-tête fixe : il ne couvre qu'une bande, la page reste utilisable. */
const EN_TETE_FIXE = `${TETE}
<div style="position:fixed;top:0;left:0;right:0;height:50px;background:#fff"><button>Menu</button></div>
<div style="height:2000px;padding-top:60px"><button id="bas" style="margin-top:900px">Tout en bas</button></div>`

/** Fenêtre native du navigateur, et fenêtre dont le contenu est un cadre intégré. */
const DIALOGUE_NATIF = `${TETE}<button id="fond">Au fond</button>
<dialog id="d" aria-label="Confirmer"><button>Oui</button></dialog><script>d.showModal()</script>`
const FENETRE_CADRE = `${TETE}<button id="fond">Au fond</button>
<div style="position:fixed;inset:0"><iframe title="Vos choix" srcdoc="<button>Refuser</button>"
  style="width:100%;height:100%;border:0"></iframe></div>`

/** Formulaire de connexion en racine d'ombre : ce qu'on y lit désormais ne doit rien livrer. */
const CONNEXION = `${TETE}<div id="c" style="display:block"></div><script>
  document.getElementById('c').attachShadow({ mode: 'open' }).innerHTML =
    '<input id="mdp" type="password" value="hunter2" style="position:absolute;left:0;top:0;width:200px;height:40px">';
</script>`

/** Ce qui se clique sans le déclarer : seul le curseur en forme de main le dit. */
const CURSEUR = `${TETE}<style>.main{cursor:pointer}</style>
<div><div id="case" class="main" style="width:24px;height:24px;border:1px solid"></div><span>Code promo</span></div>
<label class="main"><input type="checkbox" style="display:none">Sans emballage</label>
<div class="main" id="carte"><a href="/p/1">Parfum</a><p>Voir la fiche</p></div>
<button class="main"><span id="dedans">Valider</span></button>
<p>Texte simple</p>`

const SCENARIOS = {
  curseur: { html: CURSEUR, etapes: [lire, viser({ ref: 1 })] },
  connexion: { html: CONNEXION, etapes: [lire, viser({ x: 50, y: 20 }), viser({ ref: 1 })] },
  boutique: {
    html: BOUTIQUE,
    etapes: [
      lire,
      viser({ selecteur: '#panier' }),
      viser({ x: 300, y: 220 }),
      viser({ selecteur: '#refuser' }),
      { noyau: appelPage('memoriser', []) },
      { page: "document.getElementById('bandeau').shadowRoot.getElementById('refuser').click()" },
      { page: "document.getElementById('total').textContent = 'Total 87,21 €'" },
      { noyau: appelPage('nouveautes', []) },
      viser({ selecteur: '#panier' }),
      lire
    ]
  },
  caseDessinee: {
    html: CASE_DESSINEE,
    etapes: [lire, viser({ selecteur: '#ml150' }), viser({ x: 100, y: 20 })]
  },
  appliFixe: { html: APPLI_FIXE, etapes: [lire, viser({ selecteur: '#ok' })] },
  enTeteFixe: { html: EN_TETE_FIXE, etapes: [lire, viser({ selecteur: '#bas' })] },
  dialogueNatif: { html: DIALOGUE_NATIF, etapes: [lire, viser({ selecteur: '#fond' })] },
  fenetreCadre: { html: FENETRE_CADRE, etapes: [lire, viser({ selecteur: '#fond' })] }
} satisfies Record<string, Scenario>

const PROCESSUS = `
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const [dossier, monde] = process.argv.slice(-2)
const echouer = (erreur) => { process.stderr.write(String((erreur && erreur.stack) || erreur)); app.exit(1) }
process.on('uncaughtException', echouer)
process.on('unhandledRejection', echouer)
app.whenReady().then(async () => {
  const scenarios = JSON.parse(readFileSync(join(dossier, 'scenarios.json'), 'utf8'))
  const fenetre = new BrowserWindow({ show: false, width: 800, height: 600, useContentSize: true, webPreferences: { backgroundThrottling: false } })
  const wc = fenetre.webContents
  const sortie = {}
  for (const [nom, scenario] of Object.entries(scenarios)) {
    const page = join(dossier, nom + '.html')
    writeFileSync(page, scenario.html)
    await fenetre.loadFile(page)
    sortie[nom] = []
    for (const etape of scenario.etapes) {
      try {
        sortie[nom].push(etape.noyau
          ? await wc.executeJavaScriptInIsolatedWorld(Number(monde), [{ code: etape.noyau }])
          : await wc.executeJavaScript(etape.page + '; null'))
      } catch (erreur) { sortie[nom].push({ erreur: String(erreur) }) }
    }
  }
  writeFileSync(join(dossier, 'sortie.json'), JSON.stringify(sortie))
  app.exit(0)
})
`

let vu: Record<keyof typeof SCENARIOS, unknown[]>

beforeAll(() => {
  writeFileSync(join(dossier, 'scenarios.json'), JSON.stringify(SCENARIOS))
  writeFileSync(join(dossier, 'principal.cjs'), PROCESSUS)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const r = spawnSync(
    electron,
    [join(dossier, 'principal.cjs'), dossier, String(MONDE_ISOLE_NAVIGATEUR)],
    { encoding: 'utf8', env, timeout: 60_000 }
  )
  if (r.status !== 0)
    throw new Error(`Electron a échoué (code ${r.status}) : ${r.stderr || r.error?.message || ''}`)
  vu = JSON.parse(readFileSync(join(dossier, 'sortie.json'), 'utf8'))
}, 90_000)

const lecture = (nom: keyof typeof SCENARIOS, rang = 0): InstantanePage =>
  vu[nom][rang] as InstantanePage
const cible = (nom: keyof typeof SCENARIOS, rang: number): LocalisationPage =>
  vu[nom][rang] as LocalisationPage

describe('un bandeau en racine d’ombre, par-dessus la page', () => {
  it('ses boutons sont numérotés et son texte est lu', () => {
    const noms = lecture('boutique').elements.map((e) => e.nom)
    expect(noms).toContain('Continuer sans accepter')
    expect(noms).toContain('Accepter tout')
    expect(lecture('boutique').texte).toContain('Nous utilisons des cookies.')
    // La feuille de style de la racine d'ombre n'est pas du texte de la page.
    expect(lecture('boutique').texte).not.toContain('position:fixed')
  })

  it('la lecture le signale, avec les numéros qui servent à le fermer', () => {
    const { devant, elements } = lecture('boutique')
    expect(devant?.nom).toBe('Informations sur le cookie')
    const noms = devant?.refs.map((ref) => elements.find((e) => e.ref === ref)?.nom)
    expect(noms).toEqual(['Continuer sans accepter', 'Accepter tout'])
  })

  it('viser un bouton dessous dit par quoi il est recouvert ; viser le bandeau, non', () => {
    expect(cible('boutique', 1)).toMatchObject({
      trouve: true,
      recouvertPar: 'Informations sur le cookie'
    })
    expect(cible('boutique', 3)).toMatchObject({
      trouve: true,
      description: 'button « Continuer sans accepter »'
    })
    expect(cible('boutique', 3).recouvertPar).toBeUndefined()
  })

  it('un point nomme le vrai bouton touché, jusque dans la racine d’ombre', () => {
    // Avant : « div «  » », l'hôte du composant, et l'agent ne savait pas ce qu'il avait cliqué.
    expect(cible('boutique', 2).description).toMatch(/^button « (Continuer|Accepter)/)
  })

  it('une fois fermé, le bouton n’est plus recouvert et la lecture ne signale plus rien', () => {
    expect(cible('boutique', 8).recouvertPar).toBeUndefined()
    expect(lecture('boutique', 9).devant).toBeUndefined()
  })
})

describe('un mot de passe dans une racine d’ombre', () => {
  it('n’est jamais livré par la lecture, et reste un champ secret, visé par numéro ou par point', () => {
    expect(lecture('connexion').elements).toMatchObject([{ ref: 1, role: 'password' }])
    expect(JSON.stringify(vu.connexion)).not.toContain('hunter2')
    // Par un point, la garde ne voyait que l'hôte du composant : un champ ordinaire à ses yeux.
    expect(cible('connexion', 1).secret).toBe(true)
    expect(cible('connexion', 2).secret).toBe(true)
  })
})

describe('un élément cliquable qui ne le déclare pas', () => {
  it('est numéroté une seule fois, sans doubler ce qu’il contient ni ce qui le contient', () => {
    expect(lecture('curseur').elements.map((e) => [e.role, e.nom])).toEqual([
      ['cliquable', ''],
      ['cliquable', 'Sans emballage'],
      ['link', 'Parfum'],
      ['button', 'Valider']
    ])
  })

  it('une case dessinée sans texte dit celui qui la suit', () => {
    expect(lecture('curseur').elements[0].indice).toBe('repère case · avant « Code promo »')
    expect(cible('curseur', 1)).toMatchObject({
      trouve: true,
      description: 'cliquable sans nom (repère case · avant « Code promo »)'
    })
  })
})

describe('un élément sans nom porte un indice', () => {
  const indice = (id: 'button' | 'link'): string | undefined =>
    lecture('boutique').elements.find((e) => e.role === id && !e.nom)?.indice

  it('un bouton fait d’images : ses images et le texte qui le précède', () => {
    expect(indice('button')).toContain('paypal')
    expect(indice('button')).toContain('ou paiement express')
  })

  it('un lien vide : son adresse', () => {
    expect(indice('link')).toContain('/mon-compte/connexion')
  })

  it('jumeau : un élément nommé n’a pas d’indice', () => {
    const panier = lecture('boutique').elements.find((e) => e.nom === 'Ajouter au panier')
    expect(panier).toBeDefined()
    expect(panier?.indice).toBeUndefined()
  })
})

describe('ce qu’un geste a changé à l’écran', () => {
  it('rend les lignes nouvelles seulement', () => {
    const n = vu.boutique[7] as NouveautesPage
    expect(n.connu).toBe(true)
    expect(n.nouvelles).toEqual(['Total 87,21 €'])
  })
})

describe('jumeaux : ce qui ressemble à une fenêtre par-dessus la page et n’en est pas une', () => {
  it('case dessinée par-dessus son champ : le clic reste permis', () => {
    expect(cible('caseDessinee', 1)).toMatchObject({ trouve: true })
    expect(cible('caseDessinee', 1).recouvertPar).toBeUndefined()
    expect(lecture('caseDessinee').devant).toBeUndefined()
  })

  it('application entière dans un conteneur fixe', () => {
    expect(lecture('appliFixe').devant).toBeUndefined()
    expect(cible('appliFixe', 1).recouvertPar).toBeUndefined()
  })

  it('en-tête fixe : rien de signalé, et un bouton plus bas se vise', () => {
    expect(lecture('enTeteFixe').devant).toBeUndefined()
    expect(cible('enTeteFixe', 1)).toMatchObject({ trouve: true })
    expect(cible('enTeteFixe', 1).recouvertPar).toBeUndefined()
  })
})

describe('les autres fenêtres par-dessus la page', () => {
  it('fenêtre native du navigateur', () => {
    expect(lecture('dialogueNatif').devant?.nom).toBe('Confirmer')
    expect(cible('dialogueNatif', 1).recouvertPar).toBe('Confirmer')
  })

  it('fenêtre dont le contenu est un cadre intégré : signalée comme illisible d’ici', () => {
    expect(lecture('fenetreCadre').devant).toMatchObject({ nom: 'Vos choix', cadreIntegre: true })
    expect(cible('fenetreCadre', 1).recouvertPar).toBe('Vos choix')
  })
})
