/** LE MÊME REFUS, quand l'agent confie la correction à un travail séparé pendant son tour. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  APRES,
  AUTO,
  CLOTURE,
  DECLARATION,
  DEMANDE,
  FICHIER,
  PARTI,
  REFUS,
  ligne,
  ouvrirApp
} from './fin-de-tour.harness'
import { commandeBilanGrow } from '../__fixtures__/bilan-grow'
import { autorisationDuFil } from '../git/git-apres-fil'

describe('un refus que les règles de mots ne voient pas, déclaré par l’agent du tour', () => {
  describe('travail séparé pendant le tour', () => {
    const lancer =
      '<cmd>{"name":"orchestrate","args":{"task":"Corrige le total de facture.txt à 12."}}</cmd>'
    const bilan = commandeBilanGrow()
    const sansRefus = 'AUTOWIN_BESOIN_V1: nouveau'
    const local = { dossier: true, branche: true, distant: false }
    const copie = { dossier: false, branche: false, distant: false }
    const commit = DECLARATION.replace('envoi', 'commit')
    const citation = `\`\`\`\n${DECLARATION}\n\`\`\`\n${sansRefus}`

    it.each([
      ['sans déclaration', REFUS, [`${sansRefus}\n${lancer}`], PARTI],
      ['avant la commande', REFUS, [`${DECLARATION}\n${lancer}`], local],
      ['après la commande', REFUS, [`${lancer}\n${DECLARATION}`], local],
      ['ligne déjà diffusée', REFUS, [`${lancer}\n${DECLARATION}`], local],
      ['commit interdit', REFUS, [`${lancer}\n${commit}`], copie],
      ['citation', REFUS, [`${citation}\n${lancer}`], PARTI],
      ['mode auto', AUTO, [`${DECLARATION}\n${lancer}`], PARTI],
      ['mode auto sans ligne', AUTO, [lancer], PARTI],
      ['ligne oubliée deux fois', REFUS, [lancer, lancer], PARTI],
      ['deux commandes sans ligne', REFUS, [lancer + lancer, lancer], PARTI],
      ['ligne réclamée', REFUS, [lancer, `${DECLARATION}\n${lancer}`], local],
      ['après grow', '/build ' + REFUS, ['', DECLARATION], local],
      ['après grow sans ligne', '/build ' + REFUS, ['', 'Rien à ajouter.', DECLARATION], local],
      ['deux oublis après grow', '/build ' + REFUS, ['', 'Rien.', 'Toujours rien.'], PARTI]
    ] as const)('%s', async (cas, demande, reponses, attendu) => {
      const app = await ouvrirApp({ copieParFil: false })
      if (demande === AUTO) await app.tour(DEMANDE, [{ dit: ligne() }])
      const depart: { appel: number; interdit?: string }[] = []
      const executer = app.bus.exec.bind(app.bus)
      const avant = app.modele.consignes.length
      vi.spyOn(app.bus, 'exec').mockImplementation((...args) => {
        if (args[0] === 'orchestrate')
          depart.push({
            appel: app.modele.consignes.length - avant,
            interdit: autorisationDuFil(app.os, app.id).interdit
          })
        return executer(...args)
      })
      const { appels } = await app.tour(demande, [
        ...reponses.map((dit, i) => ({
          dit: (i === 0 ? bilan : '') + dit,
          diffuse: cas === 'ligne déjà diffusée'
        })),
        { dit: CLOTURE }
      ])
      const interdit = attendu === copie ? 'commit' : attendu === local ? 'envoi' : undefined
      expect(depart).toEqual([{ appel: reponses.length, interdit }])
      expect(appels).toHaveLength(reponses.length + 1)
      if (reponses.length > (demande.startsWith('/build') ? 2 : 1))
        expect(appels.at(-2)?.match(/NON LANCÉ.*AUTOWIN_BESOIN_V1/gu)).toHaveLength(1)
      expect([...app.modele.copiesModifiees.values()]).toContain(APRES)
      expect(app.modele.copiesModifiees.has(app.depot)).toBe(false)
      expect(app.etat()).toEqual(attendu)
      const texte = app
        .fil()
        .filter((m) => m.turnId && m.role === 'assistant')
        .at(-1)?.content
      if (reponses.some((r) => r.includes(DECLARATION)))
        expect(texte?.split(DECLARATION)).toHaveLength(2)
    })

    it.each([
      ['reprise sans refus', sansRefus, true],
      ['reprise après coupure', DECLARATION, false],
      ['lot dont le chef répond encore', DECLARATION, false]
    ] as const)('%s', async (cas, dit, distant) => {
      const app = await ouvrirApp({ copieParFil: false })
      const { os, id } = app
      if (cas === 'lot dont le chef répond encore') {
        const chef = os.conversations.create({ title: 'Plan', provider: app.modele.id }).id
        os.contextePublication = (fil) => (fil === id ? { chef } : {})
        os.conversations.beginTurn(chef, { content: REFUS }, { turnId: 'chef' })
        os.conversations.applyTurnEvent(chef, 'chef', { kind: 'delta', streamId: '1', text: dit })
        expect(os.conversations.get(chef)?.messages.at(-1)?.status).toBe('streaming')
      } else {
        const { ok } = await app.tour(REFUS, [{ dit, rompu: true }])
        expect(ok).toBe(false)
        os.conversations.hydrate(JSON.parse(JSON.stringify(os.conversations.list())))
        expect(app.fil().find((m) => m.turnId)?.status).toBe('failed')
      }
      // Sans le rappel du travail d'origine, la fin de la copie passe par onRecoveredPublication.
      const run = 'run-reprise-facture'
      const chemin = await os.worktrees!.beginAsync(run, 'facture', true, { conversationId: id })
      expect(chemin).toBeDefined()
      writeFileSync(join(chemin!, FICHIER), APRES, 'utf8')
      await os.worktrees!.endAsync(run, { merge: true })
      expect(app.etat()).toEqual({ dossier: true, branche: true, distant })
      if (!distant) expect(app.avis()).toMatch(/Rien n’est envoyé : tu as demandé/)
    })
  })
})
