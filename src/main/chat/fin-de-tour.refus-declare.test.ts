/** UN REFUS D'ENVOYER DÉCLARÉ PAR L'AGENT DU TOUR, sur l'assemblage réel. */
import { describe, expect, it } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import {
  APRES,
  AUTO,
  CLOTURE,
  DECLARATION,
  PARTI,
  REFUS,
  RETENU,
  corrige,
  declaree,
  ligne,
  ouvrirApp,
  type Appel
} from './fin-de-tour.harness'
import { autorisationDuFil } from '../git/git-apres-fil'
import { ConversationStore } from '../store/conversations'

describe('un refus que les règles de mots ne voient pas, déclaré par l’agent du tour', () => {
  const reecrit = (total: number, dit: string): Appel => ({ ecrit: `total : ${total}\n`, dit })

  it('sans déclaration, la phrase seule laisse partir : c’est le défaut que la déclaration couvre', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour(REFUS, [corrige(ligne())])
    expect(app.etat()).toEqual(PARTI)
  })

  it('déclaré, il retient l’envoi dès ce tour', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour(REFUS, [corrige(declaree)])
    expect(app.etat()).toEqual(RETENU)
    await attendreQue(() => /Rien n’est envoyé : tu as demandé/.test(app.avis()))
  })

  it('depuis la copie du fil : « envoi » entre en local sans partir, « commit » reste dans la copie', async () => {
    const envoi = await ouvrirApp()
    await envoi.tour(REFUS, [corrige(declaree)])
    expect(envoi.etat()).toEqual({ dossier: true, branche: true, distant: false })
    expect(envoi.ajouter).not.toHaveBeenCalled()
    const commit = await ouvrirApp()
    await commit.tour(REFUS, [corrige(ligne(' · commit interdit'))])
    expect(commit.etat()).toEqual({ dossier: false, branche: false, distant: false })
    expect(commit.ajouter).not.toHaveBeenCalled()
  })

  it('il tient après un redémarrage, et une réponse suivante sans suffixe ne le lève pas', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour(REFUS, [corrige(declaree)])
    const relu = new ConversationStore()
    relu.hydrate(JSON.parse(JSON.stringify(app.os.conversations.list())))
    app.os.conversations.hydrate(relu.list())
    await app.tour('Ajoute le titre.', [{ ecrit: `${APRES}titre\n`, dit: ligne() }])
    expect(app.etat()).toMatchObject({ branche: false, distant: false })
  })

  it.each([
    [
      'citée dans un bloc de code',
      REFUS,
      `${CLOTURE}\n\`\`\`\n${DECLARATION}\n\`\`\`\nAUTOWIN_BESOIN_V1: suite`
    ],
    ['après un message du mode auto', AUTO, declaree]
  ])('%s, elle ne retient rien', async (_cas, demande, dit) => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour('Corrige la facture.', [reecrit(11, ligne())])
    expect(app.etat()).toEqual({ dossier: false, branche: true, distant: true })
    const avant = app.distant()
    await app.tour(demande, [corrige(dit)])
    expect(autorisationDuFil(app.os, app.id).refus).toBeUndefined()
    expect(app.distant()).not.toBe(avant)
  })

  // fix-ok: en exigeant une réponse terminée, la reprise poussait réellement la facture malgré
  // la déclaration conservée dans le fil. Une coupure ne peut pas lever ce refus.
  it('une coupure ne vaut pas autorisation de publier à la reprise', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    const { ok } = await app.tour(REFUS, [{ dit: declaree, rompu: true }])
    expect(ok).toBe(false)
    expect(
      app
        .fil()
        .map((m) => m.content)
        .join('\n')
    ).toContain(DECLARATION)
    await app.tour('Reprends la correction de la facture.', [corrige(ligne())])
    expect(app.etat()).toEqual(RETENU)
  })
})
