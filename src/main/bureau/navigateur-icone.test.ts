import { describe, expect, it, vi } from 'vitest'
import {
  TAILLE_MAX_ICONE,
  iconeEnDonnees,
  lireIconeDuSite,
  typeDIcone,
  type IconeRecuperee
} from './navigateur-icone'

/** L'icône réelle d'uniwork-immo (frontend/src/app/icon.svg), servie par Next en `/icon.svg?…`. */
const SVG_UNIWORK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1b1b19"/></svg>'
const octets = (texte: string): Uint8Array => new TextEncoder().encode(texte)
const reponse = (partiel: Partial<IconeRecuperee>): IconeRecuperee => ({
  ok: true,
  type: null,
  octets: new Uint8Array(),
  ...partiel
})

describe('lireIconeDuSite — l’icône de l’onglet en data:', () => {
  it('rend l’icône SVG servie par le site, en data: lisible par l’interface', async () => {
    const recuperer = vi.fn(async () =>
      reponse({ type: 'image/svg+xml', octets: octets(SVG_UNIWORK) })
    )
    const icone = await lireIconeDuSite(
      ['http://127.0.0.1:3001/icon.svg?icon.11jj8z3qbkzyv.svg'],
      recuperer
    )
    expect(icone).toBe(`data:image/svg+xml;base64,${Buffer.from(SVG_UNIWORK).toString('base64')}`)
    expect(recuperer).toHaveBeenCalledWith('http://127.0.0.1:3001/icon.svg?icon.11jj8z3qbkzyv.svg')
  })

  it('passe à la proposition suivante quand une icône manque, échoue ou n’est pas une image', async () => {
    const recuperer = vi.fn(async (url: string) => {
      if (url.endsWith('/absente.ico')) return reponse({ ok: false })
      if (url.endsWith('/injoignable.png')) throw new Error('net::ERR_CONNECTION_REFUSED')
      if (url.endsWith('/page-erreur.ico'))
        return reponse({ type: 'text/html', octets: octets('<html>') })
      return reponse({ type: 'image/png', octets: new Uint8Array([137, 80, 78, 71]) })
    })
    const icone = await lireIconeDuSite(
      [
        'https://exemple.fr/absente.ico',
        'https://exemple.fr/injoignable.png',
        'https://exemple.fr/page-erreur.ico',
        'https://exemple.fr/bonne.png'
      ],
      recuperer
    )
    expect(icone).toBe('data:image/png;base64,iVBORw==')
  })

  it('aucune icône lisible : null, et l’onglet garde son allure', async () => {
    expect(await lireIconeDuSite([], vi.fn())).toBeNull()
    expect(
      await lireIconeDuSite(['https://exemple.fr/favicon.ico'], async () => reponse({ ok: false }))
    ).toBeNull()
  })

  /* Contrôles négatifs : rien d'autre que le web n'est lu, rien de lourd n'entre dans l'interface. */
  it('ne lit ni fichier local ni protocole inconnu', async () => {
    const recuperer = vi.fn(async () => reponse({ type: 'image/png', octets: new Uint8Array([1]) }))
    expect(
      await lireIconeDuSite(['file:///C:/Windows/win.ico', 'chrome://favicon/x'], recuperer)
    ).toBeNull()
    expect(recuperer).not.toHaveBeenCalled()
  })

  it('refuse une icône trop lourde, lue ou déjà en data:', async () => {
    const lourde = new Uint8Array(TAILLE_MAX_ICONE + 1)
    expect(iconeEnDonnees('image/png', lourde)).toBeNull()
    const enDonnees = `data:image/png;base64,${'A'.repeat(TAILLE_MAX_ICONE * 2)}`
    expect(await lireIconeDuSite([enDonnees], vi.fn())).toBeNull()
    expect(await lireIconeDuSite(['data:image/png;base64,iVBORw=='], vi.fn())).toBe(
      'data:image/png;base64,iVBORw=='
    )
  })

  it('ne lit que les quatre premières propositions', async () => {
    const recuperer = vi.fn(async () => reponse({ ok: false }))
    await lireIconeDuSite(
      ['1', '2', '3', '4', '5'].map((n) => `https://exemple.fr/${n}.ico`),
      recuperer
    )
    expect(recuperer).toHaveBeenCalledTimes(4)
  })
})

describe('typeDIcone', () => {
  it('prend l’en-tête quand il dit image/…, sinon l’extension si le serveur ne dit rien de précis', () => {
    expect(typeDIcone('https://x.fr/a', 'image/svg+xml; charset=utf-8')).toBe('image/svg+xml')
    expect(typeDIcone('https://x.fr/favicon.ico', 'application/octet-stream')).toBe('image/x-icon')
    expect(typeDIcone('https://x.fr/icon.svg?v=2', null)).toBe('image/svg+xml')
    expect(typeDIcone('https://x.fr/favicon.ico', 'text/html')).toBeNull()
    expect(typeDIcone('https://x.fr/sans-extension', null)).toBeNull()
  })
})
