import { describe, expect, it } from 'vitest'
import { analyserArguments, bilanOnglets } from './extension-chrome.mjs'

describe('extension-chrome — arguments', () => {
  it('lit le scénario complet', () => {
    const o = analyserArguments([
      '--port',
      '9377',
      '--extension',
      'C:\\ext',
      '--url',
      'https://exemple.fr/film',
      '--cliquer',
      'Regarder',
      '--console',
      '[mon-ext]',
      '--present',
      'video',
      '--present',
      '[role=dialog]',
      '--attente',
      '6'
    ])
    expect(o).toEqual({
      port: 9377,
      extension: 'C:\\ext',
      url: 'https://exemple.fr/film',
      cliquer: 'Regarder',
      console: '[mon-ext]',
      present: ['video', '[role=dialog]'],
      attente: 6
    })
  })

  it('refuse un scénario sans port ni adresse, plutôt que de viser un Chrome au hasard', () => {
    expect(() => analyserArguments(['--url', 'https://exemple.fr'])).toThrow(/--port/)
    expect(() => analyserArguments(['--port', '9377'])).toThrow(/--url/)
  })

  it('refuse une option inconnue ou sans valeur', () => {
    expect(() => analyserArguments(['--port', '9377', '--url', 'x', '--clique', 'a'])).toThrow(
      /inconnue/
    )
    expect(() => analyserArguments(['--port', '9377', '--url', '--attente', '3'])).toThrow(
      /manquante/
    )
  })
})

describe('extension-chrome — onglets ouverts pendant le scénario', () => {
  it("garde la vraie adresse d'un onglet né sur about:blank, et dit s'il a été refermé", () => {
    const onglets = bilanOnglets([
      {
        method: 'Target.targetCreated',
        t: 2.03,
        params: { targetInfo: { targetId: 'A', type: 'page', url: 'about:blank' } }
      },
      {
        method: 'Target.targetInfoChanged',
        params: { targetInfo: { targetId: 'A', type: 'page', url: 'https://pub.exemple/go/1' } }
      },
      { method: 'Target.targetDestroyed', params: { targetId: 'A' } }
    ])
    expect(onglets).toEqual([
      {
        adresse: 'https://pub.exemple/go/1',
        adresses: ['about:blank', 'https://pub.exemple/go/1'],
        ouvertA: 2.03,
        ferme: true
      }
    ])
  })

  it("ignore ce qui n'est pas un onglet (service worker de l'extension, iframe)", () => {
    expect(
      bilanOnglets([
        {
          method: 'Target.targetCreated',
          t: 1,
          params: {
            targetInfo: { targetId: 'S', type: 'service_worker', url: 'chrome-extension://x/bg.js' }
          }
        },
        {
          method: 'Target.targetCreated',
          t: 1,
          params: { targetInfo: { targetId: 'F', type: 'iframe', url: 'https://lecteur.exemple' } }
        }
      ])
    ).toEqual([])
  })
})
