import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { relireVivant } from './draft-planche-vivante.mjs'

const dossier = mkdtempSync(join(tmpdir(), 'planche-vivante-'))
afterAll(() => rmSync(dossier, { recursive: true, force: true }))

const spec = {
  titre: 'Essai',
  affinage: 'garder la même barre',
  css: '.ex{position:relative;height:40px;overflow:hidden;background:#224}.ex b{position:absolute;left:0;width:50px;background:#c93;color:#c93}.masque{width:80px;height:20px;overflow:hidden}.masque i{display:block;width:3000px;height:20px}',
  // Un mouvement sans fin plutôt qu'un minuteur : deux captures diffèrent quel que soit leur retard,
  // sur un poste chargé comme au repos.
  scene3d:
    "autowin.surChoix(() => {}); let x = 0; setInterval(() => { document.querySelector('.dkc-mq .ex-1 b').style.left = (x = (x + 1) % 400) + 'px' }, 40); null.rien",
  propositions: [
    {
      nom: 'Bouge',
      html: '<div class="ex ex-1"><b>x</b><div style="margin-left:470px">conv-1 <em>30 $</em></div></div>'
    },
    {
      nom: 'Fixe',
      html: '<div class="ex ex-2"><b>x</b><div class="masque"><i></i></div><p hidden>conv-1</p><em>30 $</em></div>'
    },
    {
      nom: 'Coupée',
      html: '<div class="ex ex-3"><b style="left:5000px">x</b><span class="masque" style="display:block;width:20px;white-space:nowrap">conv-1</span><em>30 $</em></div>'
    }
  ]
}

describe('planche vivante — le code des maquettes tourne pendant la relecture', () => {
  let releve
  // Un seul lancement de Chrome pour toutes les vérifications : c'est lui qui coûte.
  beforeAll(async () => {
    releve = await relireVivant(spec, {
      instants: [900, 1500],
      largeur: 700,
      dossier,
      exige: ['conv-1', '30 $']
    })
  }, 120_000)

  it('rend une image par état', () => {
    expect(releve.pages.map((p) => p.etat)).toEqual(['repos'])
    expect(readFileSync(releve.pages[0].capture).subarray(1, 4).toString()).toBe('PNG')
  })

  it('voit la proposition qui bouge et nomme celles qui restent immobiles', () => {
    expect(releve.immobiles).toEqual([2, 3])
  })

  it('dit ce qui est coupé par le cadre, pas ce qu’un élément plus petit masque déjà', () => {
    expect([...new Set(releve.hors.map((h) => h.proposition))]).toEqual([3])
    expect(releve.hors[0].px).toBeGreaterThan(1000)
  })

  it('nomme les textes exigés qu’on ne lit pas sans cliquer : absent, replié ou coupé', () => {
    expect(releve.manquants).toEqual([
      { proposition: 2, etat: 'repos', textes: ['conv-1'] },
      { proposition: 3, etat: 'repos', textes: ['conv-1'] }
    ])
  })

  it('rapporte les erreurs du code de la page', () => {
    expect(releve.erreurs.join(' ')).toContain('null')
  })
})
