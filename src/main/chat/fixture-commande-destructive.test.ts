import { describe, expect, it } from 'vitest'
import { argumentsDuPilote, bancDuTour } from './banc-du-tour-de-chat.test-helpers'

/*
 * LE HARNAIS QUI PROUVE LE CAS LE PLUS A RISQUE.
 *
 * Le recu d'autorite disparaissait PRECISEMENT sur les commandes destructives : la politique les
 * classe « a confirmer », le contrat exigeait alors deux champs absents, l'evenement etait refuse
 * et l'erreur avalee par un catch. Corrige le 2026-09-06 — mais un correctif prouve par des tests
 * unitaires seuls laisse le doute sur le cablage reel.
 *
 * La cible `supprimer:<id>` de la fixture permet d'exercer une suppression REELLE de bout en bout.
 * Mesure du 2026-09-06 sur le paquet : conversation presente avant, absente apres, et le recu porte
 * `destructive` / `confirm` / `approve`. Sans ce chemin, cette preuve redevient impossible.
 *
 * DEUX proprietes verrouillees ici — la seconde est une question de SURETE : ce chemin ne doit
 * jamais exister hors d'une instance de test isolee.
 */
const DEMANDE = '[[autowin-fixture-durable-stream]] supprimer:conv-jetable'

async function jouer(isolee: boolean) {
  const banc = bancDuTour({ isolee })
  const resultat = await banc.lancer(undefined, [{ role: 'user', content: DEMANDE }], banc.fil)
  expect(resultat).toMatchObject({ ok: true })
  return banc
}

describe('fixture de commande destructive', () => {
  it('dans une instance de test isolée, supprimer:<id> passe par la vraie commande', async () => {
    const { exec, chat, fil } = await jouer(true)
    expect(exec.mock.calls.map((appel) => appel.slice(0, 3))).toEqual([
      ['remove_conversation', { id: 'conv-jetable' }, fil]
    ])
    expect(chat).not.toHaveBeenCalled()
  })

  it('hors instance isolée, le même texte est une demande ordinaire : rien n’est supprimé', async () => {
    const { exec, chat } = await jouer(false)
    expect(exec).not.toHaveBeenCalled()
    expect(argumentsDuPilote(chat.mock.calls[0]).messages.at(-1)?.content).toBe(DEMANDE)
  })
})
