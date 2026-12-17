// Preuve CDP de la coquille Settings (sections Providers/Routage et Diagnostic) : conteneur opaque, barre de sections et élément actif visibles.
import { attendreDansLaPage } from './cdp-attente.mjs'
import { cheminArtefact, ecrireSousDepot } from './racine-depot.mjs'
import { urlCiblesCdp } from './cdp-port.mjs'
const targets = await (await fetch(urlCiblesCdp())).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('Fenêtre Autowin introuvable via CDP')
const socket = new WebSocket(page.webSocketDebuggerUrl)
let nextId = 0
const pending = new Map()
socket.onmessage = ({ data }) => {
  const m = JSON.parse(data)
  const cb = pending.get(m.id)
  if (cb) {
    pending.delete(m.id)
    m.error ? cb.reject(new Error(m.error.message)) : cb.resolve(m.result)
  }
}
await new Promise((r) => (socket.onopen = r))
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++nextId
    pending.set(id, { resolve: res, reject: rej })
    socket.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e) => {
  const r = await send('Runtime.evaluate', {
    expression: e,
    returnByValue: true,
    awaitPromise: true
  })
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  }
  return r.result?.value
}
const clickSection = (re) =>
  `(()=>{const b=[...document.querySelectorAll('.settings-nav .settings-nav-item')].find(x=>${re}.test(x.textContent||''));if(!b)throw new Error('Section Settings introuvable : '+${re});b.click();return true})()`
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' })
  const o = cheminArtefact(`${name}.png`)
  ecrireSousDepot(o, Buffer.from(s.data, 'base64'))
  return o
}

// Attendre l'ETAT, jamais une duree : voir scripts/cdp-attente.mjs.
const attendre = (expression, plafond) => attendreDansLaPage(ev, expression, plafond)

// SETTINGS > PROVIDERS (ROUTAGE)
await ev(
  `(()=>{const nav=document.querySelector('[data-testid="nav-settings"]');if(!nav)throw new Error('Navigation Settings introuvable');nav.click();return true})()`
)
await attendre(
  `Boolean(document.querySelector('[data-testid="settings-view"]') && document.querySelector('.settings-nav'))`
)
await ev(clickSection(/providers|routage|routing/i))
await attendre(`Boolean(document.querySelector('.router-view'))`)
const routing = await ev(
  `(()=>{const rv=document.querySelector('.router-view');const nav=document.querySelector('.settings-nav');const act=document.querySelector('.settings-nav .settings-nav-item.is-active');return {routerBg:rv?getComputedStyle(rv).backgroundColor:null,routerBorder:rv?getComputedStyle(rv).borderTopWidth:null,navBg:nav?getComputedStyle(nav).backgroundColor:null,navBorder:nav?getComputedStyle(nav).borderTopWidth:null,navRadius:nav?getComputedStyle(nav).borderRadius:null,activeBg:act?getComputedStyle(act).backgroundColor:null,activeBorder:act?getComputedStyle(act).borderTopColor:null,activeLabel:act?act.textContent.trim():null}})()`
)
const routingPng = await shot('shell-routing')

// SETTINGS > DIAGNOSTIC
await ev(clickSection(/diagnostic|préflight|preflight/i))
await attendre(`Boolean(document.querySelector('.settings-preflight'))`)
const diag = await ev(
  `(()=>{const p=document.querySelector('.settings-preflight');const act=document.querySelector('.settings-nav .settings-nav-item.is-active');return {present:!!p,bg:p?getComputedStyle(p).backgroundColor:null,border:p?getComputedStyle(p).borderTopWidth:null,fills:p?p.getBoundingClientRect().height:null,activeLabel:act?act.textContent.trim():null}})()`
)
const diagPng = await shot('shell-diagnostic')

console.log(JSON.stringify({ routing, routingPng, diag, diagPng }, null, 2))
socket.close()
