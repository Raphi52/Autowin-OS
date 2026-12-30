import { describe, expect, it, vi } from 'vitest'
import type { SendOptions, SendResult } from '../providers/types'
import * as proprietaires from '../fichiers/proprietaire-fichier'
import * as serveurs from '../skills/skill-node-mcp'
import { lanceurDuLot, registreAvecOutilsDuLot } from './outils-du-lot'

vi.mock('../skills/skill-node-mcp', { spy: true })
vi.mock('../fichiers/proprietaire-fichier', { spy: true })

const specs = [{ name: 'ecrire_a_un_fil', description: 'écrire', args: {} }]
const build = {
  execution: { cwd: 'C:\\ws', sandbox: 'danger-full-access', phaseAppelante: 'build' }
} as SendOptions

function monter(send: () => Promise<SendResult>): {
  envoyer: () => Promise<SendResult>
  vus: SendOptions[]
  details: string[]
} {
  const vus: SendOptions[] = []
  const details: string[] = []
  const registre = registreAvecOutilsDuLot(
    {
      send: (_id: string, _m: unknown[], opts: SendOptions = {}) => {
        vus.push(opts)
        return send()
      }
    },
    () => ({ exec: async () => ({ ok: true }), catalogue: () => specs }),
    (s) => details.push(s.detail ?? '')
  )
  return { envoyer: () => registre.send('claude', [], build), vus, details }
}

describe('registreAvecOutilsDuLot : une panne des outils n’arrête jamais l’étape', () => {
  const resultat: SendResult = { text: 'ok', provider: 'claude', systemInjected: false }

  it.each([
    [new Error('port refusé'), 'port refusé'],
    ['coupé', 'coupé']
  ])(
    'le serveur ne démarre pas (%s) : l’étape part sans outil, et c’est dit',
    async (panne, dit) => {
      vi.mocked(serveurs.demarrerServeurOutilsNoeudSkill).mockRejectedValueOnce(panne)
      const b = monter(async () => resultat)
      await expect(b.envoyer()).resolves.toBe(resultat)
      expect(b.vus).toEqual([build])
      expect(b.details).toEqual([`outils de l’app indisponibles pour build : ${dit}`])
    }
  )

  it('l’envoi échoue : son erreur remonte telle quelle, une seule fois, et le serveur est fermé', async () => {
    const b = monter(async () => {
      throw new Error('modèle coupé')
    })
    await expect(b.envoyer()).rejects.toThrow('modèle coupé')
    expect(b.vus).toHaveLength(1)
    const serveur = JSON.parse(b.vus[0].skillNodeTools!.mcpConfig).mcpServers.autowin
    await expect(
      fetch(serveur.url, { method: 'POST', headers: serveur.headers, body: '{}' })
    ).rejects.toThrow()
  })
})

describe('lanceurDuLot : à qui est ce fichier', () => {
  it.each([
    [new Error('git absent'), 'git absent'],
    ['coupé', 'coupé']
  ])('une lecture qui échoue (%s) est dite à l’étape, sans la casser', async (panne, dit) => {
    vi.mocked(proprietaires.lireProprietairesDeFichiers).mockRejectedValueOnce(panne)
    const lanceur = lanceurDuLot(
      'conv-1',
      {
        estUnLot: () => true,
        exec: async () => ({ ok: true }),
        catalogue: () => [{ name: 'proprietaire_fichier', description: 'x', args: {} }]
      },
      'C:\\ws'
    )!
    expect(await lanceur.exec('proprietaire_fichier', { chemins: ['a.ts'] })).toEqual({
      ok: false,
      error: dit
    })
  })
})
