import { describe, expect, it } from 'vitest'
import { AppCommandBus } from './commands'

/**
 * REFERMER LE SALVAGE PAR LOT, comme on supprime deja les conversations par lot.
 *
 * Trace causale au 2026-09-12 : 225 appels a `marquer_travail_trie` repartis sur 94 tours, dont un
 * tour a 23 appels, un a 13, un a 10. Chaque appel est un
 * aller-retour modele complet pour une ecriture d'une ligne. La version au singulier LEVE sur un
 * identifiant inconnu — comportement voulu et conserve — ce qui la rend inutilisable en boucle :
 * le premier id perime annulerait tout le reste. Le lot agrege donc au lieu de lever.
 */
describe('marquer_travaux_tries', () => {
  const busAvec = (connus: string[]) => {
    const restants = new Set(connus)
    const marques: string[] = []
    const os = {
      worktrees: {
        marquerTravailTrie: (id: string) => {
          if (!restants.has(id)) return false
          marques.push(id)
          return true
        },
        shaTravailTrie: (id: string) => `sha-${id}`
      }
    } as never
    return { bus: new AppCommandBus(os, () => {}), marques }
  }

  it('marque tout le lot en UN appel et rend le compte rendu par identifiant', async () => {
    const { bus, marques } = busAvec(['agent-a', 'agent-b'])

    const res = await bus.exec('marquer_travaux_tries', { ids: ['agent-a', 'agent-b'] })

    expect(res).toMatchObject({
      ok: true,
      data: { marques: ['agent-a', 'agent-b'], introuvables: [], count: 2 }
    })
    expect(marques).toEqual(['agent-a', 'agent-b'])
  })

  it('ignore un identifiant inconnu au lieu de faire echouer tout le lot', async () => {
    const { bus, marques } = busAvec(['agent-a'])

    const res = await bus.exec('marquer_travaux_tries', {
      ids: ['agent-a', 'disparu', 'agent-a']
    })

    // Le doublon est dedupliqué : `agent-a` n'est marqué qu'une fois.
    expect(marques).toEqual(['agent-a'])
    expect(res).toMatchObject({
      ok: true,
      data: { marques: ['agent-a'], introuvables: ['disparu'], count: 1 }
    })
  })

  it('rend le SHA juge de chaque travail marque, comme la commande au singulier', async () => {
    const { bus } = busAvec(['agent-a'])

    const res = (await bus.exec('marquer_travaux_tries', { ids: ['agent-a'] })) as {
      data: { shas: Record<string, string> }
    }

    expect(res.data.shas).toEqual({ 'agent-a': 'sha-agent-a' })
  })

  /*
   * L'OUTIL NATIF ENVOIE LA LISTE EN TEXTE (2026-10-13). `schemaEntree`
   * (skill-node-mcp.ts) declare TOUS les arguments en `type: 'string'` : le modele qui suit la
   * description (« ex. ["agent-a","agent-b"] ») envoie donc la chaine JSON, et le lot repondait
   * « ids doit etre une liste » — le marquage n'etait possible que par la voie <cmd>.
   */
  it('accepte la liste envoyee en TEXTE JSON par l outil natif', async () => {
    const { bus, marques } = busAvec(['agent-a', 'agent-b'])

    const res = await bus.exec('marquer_travaux_tries', { ids: '["agent-a","agent-b"]' })

    expect(res).toMatchObject({ ok: true, data: { marques: ['agent-a', 'agent-b'], count: 2 } })
    expect(marques).toEqual(['agent-a', 'agent-b'])
  })

  it('refuse un `ids` qui n est pas une liste, et un lot au-dela du plafond', async () => {
    const { bus } = busAvec(['agent-a'])

    expect(await bus.exec('marquer_travaux_tries', { ids: 'agent-a' })).toMatchObject({ ok: false })
    const trop = Array.from({ length: 201 }, (_, i) => `agent-${i}`)
    expect(await bus.exec('marquer_travaux_tries', { ids: trop })).toMatchObject({ ok: false })
  })

  it('ne supprime rien : la commande est declaree non destructive dans le catalogue', () => {
    const { bus } = busAvec([])
    const entree = bus.catalog().find((t) => t.name === 'marquer_travaux_tries')
    expect(entree?.annotations).toMatchObject({ destructiveHint: false, idempotentHint: true })
    expect(entree?.description).toContain('NE SUPPRIME RIEN')
  })

  /*
   * UN TRAVAIL VIT DANS LE DÉPÔT DE SON RUN. Mesuré le 2026-11-21 (conv-2109) : deux travaux d'un
   * autre dépôt que le dossier principal, listés par « Traiter » (qui lit TOUS les dépôts), ne se
   * marquaient pas — « Aucun travail trouvable » — parce que la commande ne demandait qu'au
   * gestionnaire du dossier principal.
   */
  const busDeuxDepots = () => {
    const marquesAilleurs: string[] = []
    const principal = { marquerTravailTrie: () => false, shaTravailTrie: () => undefined }
    const autreDepot = {
      marquerTravailTrie: (id: string) => {
        if (id !== 'agent-ailleurs') return false
        marquesAilleurs.push(id)
        return true
      },
      shaTravailTrie: (id: string) => (id === 'agent-ailleurs' ? 'sha-ailleurs' : undefined),
      oublierTravailTrie: (id: string) => id === 'agent-ailleurs'
    }
    const os = { worktrees: principal, tousLesCoordinateurs: () => [principal, autreDepot] } as never
    return { bus: new AppCommandBus(os, () => {}), marquesAilleurs }
  }

  it('marque un travail d un AUTRE dépôt que le dossier principal, au singulier comme en lot', async () => {
    const { bus, marquesAilleurs } = busDeuxDepots()

    expect(await bus.exec('marquer_travail_trie', { agentId: 'agent-ailleurs' })).toMatchObject({
      ok: true,
      data: { agentId: 'agent-ailleurs', trie: true, sha: 'sha-ailleurs' }
    })
    expect(await bus.exec('marquer_travaux_tries', { ids: ['agent-ailleurs', 'disparu'] })).toMatchObject({
      ok: true,
      data: { marques: ['agent-ailleurs'], introuvables: ['disparu'], shas: { 'agent-ailleurs': 'sha-ailleurs' } }
    })
    expect(marquesAilleurs).toEqual(['agent-ailleurs', 'agent-ailleurs'])
    expect(await bus.exec('marquer_travail_trie', { agentId: 'agent-ailleurs', oublier: true })).toMatchObject({
      ok: true,
      data: { oublie: true }
    })
  })

  it('laisse la commande au singulier LEVER sur un identifiant inconnu', async () => {
    const { bus } = busAvec(['agent-a'])

    const res = await bus.exec('marquer_travail_trie', { agentId: 'disparu' })

    expect(res).toMatchObject({ ok: false })
  })
})
