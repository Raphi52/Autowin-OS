import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ENTETE_REPRISE_AUTOMATIQUE } from '../chat/relance-taches-de-fond'
import { depotCiteDansLeMessage } from './depot-cite-dans-le-message'
import { promptDOrdre } from '../conversations/messages-entre-fils-app'
import { consommerReprise, poserReprise } from '../app/redemarrage-reprise'
import { buildWatchdogPrompt } from '../task-manager/watchdog-prompt'

const ACTIF = 'D:\\AutoWinOS'

/** Faux disque : seuls les chemins listes existent. */
const disque = (...presents: string[]) => {
  const set = new Set(presents.map((p) => p.toLowerCase()))
  return (chemin: string) => set.has(chemin.toLowerCase())
}

describe('depotCiteDansLeMessage', () => {
  it('rend la racine du depot cite quand elle differe du dossier actif', () => {
    const existe = disque(
      'D:\\Projets\\Contoso',
      'D:\\Projets\\Contoso\\.git',
      'D:\\Projets\\Contoso\\src'
    )
    expect(depotCiteDansLeMessage('corrige D:\\Projets\\Contoso\\src stp', ACTIF, existe)).toBe(
      'D:\\Projets\\Contoso'
    )
  })

  it('ignore la ponctuation collee au chemin', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    expect(depotCiteDansLeMessage('va dans D:\\Projets\\Contoso.', ACTIF, existe)).toBe(
      'D:\\Projets\\Contoso'
    )
  })

  it('ne bascule pas quand le depot cite EST deja le dossier actif', () => {
    const existe = disque(ACTIF, `${ACTIF}\\.git`)
    expect(depotCiteDansLeMessage(`lis ${ACTIF}`, ACTIF, existe)).toBeNull()
  })

  /*
   * LE DOSSIER CHOISI, CITÉ EN PREMIER (2026-11-23, conv-2118, 2119, 2122). Fils ouverts dans un
   * dépôt de l'utilisateur, premier message « Le dépôt est <ce dépôt>… » puis, en fin de liste, un
   * fichier de D:\AutoWinOS : les trois fils sont partis dans D:\AutoWinOS. Le dépôt actif était
   * SAUTÉ au lieu de compter comme le premier dépôt nommé.
   * Entrée qui doit faire échouer : l'autre dépôt, cité APRÈS le dossier actif, rendu comme cible.
   */
  it('ne bascule pas quand le dossier actif est le PREMIER depot cite', () => {
    const PROJET = 'D:\\Projets\\Contoso'
    const existe = disque(
      PROJET,
      `${PROJET}\\.git`,
      `${PROJET}\\docker-compose.yml`,
      ACTIF,
      `${ACTIF}\\.git`,
      `${ACTIF}\\src\\main\\gardes\\root-execution-contract.ts`
    )
    const message =
      `Le dépôt est ${PROJET}. Ajoute TZ dans ${PROJET}\\docker-compose.yml.\n` +
      `Côté Autowin : la règle de ${ACTIF}\\src\\main\\gardes\\root-execution-contract.ts.`
    expect(depotCiteDansLeMessage(message, PROJET, existe)).toBeNull()
    // Le même autre dépôt, cité AVANT le dossier actif, reste ce que l'utilisateur a nommé d'abord.
    expect(depotCiteDansLeMessage(`va dans ${ACTIF}, pas dans ${PROJET}`, PROJET, existe)).toBe(
      ACTIF
    )
  })

  it('compte un fichier du dossier actif comme le dossier actif cite en premier', () => {
    const existe = disque(
      ACTIF,
      `${ACTIF}\\.git`,
      `${ACTIF}\\src`,
      'D:\\Projets\\Contoso',
      'D:\\Projets\\Contoso\\.git'
    )
    expect(
      depotCiteDansLeMessage(`corrige ${ACTIF}\\src, comme D:\\Projets\\Contoso`, ACTIF, existe)
    ).toBeNull()
  })

  it('ne bascule pas sur un chemin qui n existe pas sur ce poste', () => {
    expect(depotCiteDansLeMessage('ouvre D:\\Nimporte\\Quoi', ACTIF, disque())).toBeNull()
  })

  it('ne bascule pas sur un dossier sans depot git', () => {
    const existe = disque('D:\\Docs', 'D:\\Docs\\note.md')
    expect(depotCiteDansLeMessage('lis D:\\Docs\\note.md', ACTIF, existe)).toBeNull()
  })

  it('ne DEVINE pas depuis un simple nom de projet', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    expect(depotCiteDansLeMessage('faut regarder le projet Contoso', ACTIF, existe)).toBeNull()
  })

  it('ne bascule pas vers un depot git IMBRIQUE dans le depot de travail actuel', () => {
    // Mesure du 2026-09-28 : la consigne de reprise citait un depot jetable range sous
    // .autowin-data ; la conversation est partie travailler DEDANS, puis a rebascule au tour suivant.
    const jetable = `${ACTIF}\\.autowin-data\\essai-garde`
    const existe = disque(ACTIF, `${ACTIF}\\.git`, jetable, `${jetable}\\.git`)
    expect(
      depotCiteDansLeMessage(
        `verifie que bash -c "git -C ${jetable} stash" est refuse`,
        ACTIF,
        existe
      )
    ).toBeNull()
  })

  it('ne bascule pas vers la copie de travail d un agent rangee dans le depot actuel', () => {
    // Une copie de travail git a un FICHIER .git : elle ressemble a un depot a part entiere.
    const copie = `${ACTIF}\\.autowin-data\\autowin-os\\worktrees\\5a94\\agent__run-1`
    const existe = disque(ACTIF, `${ACTIF}\\.git`, copie, `${copie}\\.git`, `${copie}\\src`)
    expect(depotCiteDansLeMessage(`regarde ${copie}\\src`, ACTIF, existe)).toBeNull()
  })

  it('ignore aussi le depot imbrique quand le dossier actif est un sous-dossier du depot', () => {
    const jetable = `${ACTIF}\\.autowin-data\\essai-garde`
    const existe = disque(ACTIF, `${ACTIF}\\.git`, `${ACTIF}\\src`, jetable, `${jetable}\\.git`)
    expect(depotCiteDansLeMessage(`lis ${jetable}`, `${ACTIF}\\src`, existe)).toBeNull()
  })

  it('une copie jetable citee depuis un AUTRE projet mene au projet qui la contient', () => {
    const jetable = `${ACTIF}\\.autowin-tmp\\conv-1\\copie`
    const existe = disque(ACTIF, `${ACTIF}\\.git`, jetable, `${jetable}\\.git`, `${jetable}\\src`)
    expect(
      depotCiteDansLeMessage(`commit de ${jetable}\\src`, 'D:\\Projets\\Contoso', existe)
    ).toBe(ACTIF)
    expect(depotCiteDansLeMessage(`commit de ${jetable}\\src`, ACTIF, existe)).toBeNull()
  })

  it('passe le depot imbrique et prend le depot externe cite ensuite', () => {
    const jetable = `${ACTIF}\\.autowin-data\\essai-garde`
    const existe = disque(
      ACTIF,
      `${ACTIF}\\.git`,
      jetable,
      `${jetable}\\.git`,
      'D:\\Projets\\Contoso',
      'D:\\Projets\\Contoso\\.git'
    )
    expect(
      depotCiteDansLeMessage(`compare ${jetable} et D:\\Projets\\Contoso`, ACTIF, existe)
    ).toBe('D:\\Projets\\Contoso')
  })

  it('bascule toujours d un dossier parent SANS depot vers un projet qu il contient', () => {
    const existe = disque('D:\\GIT', 'D:\\GIT\\ContosoApp', 'D:\\GIT\\ContosoApp\\.git')
    expect(depotCiteDansLeMessage('corrige D:\\GIT\\ContosoApp', 'D:\\GIT', existe)).toBe(
      'D:\\GIT\\ContosoApp'
    )
  })

  it('ne prend pas un depot VOISIN au nom prolonge pour un depot imbrique', () => {
    const existe = disque(ACTIF, `${ACTIF}\\.git`, 'D:\\AutoWinOS2', 'D:\\AutoWinOS2\\.git')
    expect(depotCiteDansLeMessage('va dans D:\\AutoWinOS2', ACTIF, existe)).toBe('D:\\AutoWinOS2')
  })

  it('accepte un partage reseau', () => {
    const existe = disque('\\\\nas1\\partage\\Brain', '\\\\nas1\\partage\\Brain\\.git')
    expect(depotCiteDansLeMessage('va dans \\\\nas1\\partage\\Brain', ACTIF, existe)).toBe(
      '\\\\nas1\\partage\\Brain'
    )
  })

  /*
   * MESSAGE ÉCRIT PAR UN AGENT (2026-10-30). Un ordre citait
   * D:/ContosoApp-arena/depart dans la LISTE DES DOSSIERS À RETIRER du Board : le fil a basculé
   * dans ce dossier, celui-là même que l'utilisateur voulait voir disparaître.
   */
  it('ne bascule pas sur un ordre d un autre fil, meme s il cite un autre depot', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    const ordre = promptDOrdre({
      id: 'msg-1',
      de: 'conv-1306',
      texte: `retire du Board : node retraits.mjs '["D:\\Projets\\Contoso"]'`
    })
    expect(depotCiteDansLeMessage(ordre, ACTIF, existe)).toBeNull()
  })

  /*
   * La consigne de restart_app arrive telle quelle, sans en-tete (ChatView l'envoie comme une frappe).
   * Celle (2026-10-30) citait la meme liste de dossiers a retirer : rejouee, elle aurait
   * fait la meme bascule que l'ordre.
   */
  it('ne bascule pas sur la consigne rejouee apres un redemarrage', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    const racine = mkdtempSync(join(tmpdir(), 'reprise-bascule-'))
    try {
      const consigne = `Reprise apres redemarrage : retire D:\\Projets\\Contoso du Board.`
      poserReprise(racine, { conversationId: 'conv-1', consigne, poseeA: 1_000 })
      expect(consommerReprise(racine, 2_000, 1_500)?.consigne).toBe(consigne)
      expect(depotCiteDansLeMessage(consigne, ACTIF, existe)).toBeNull()
      // Le meme chemin ECRIT par l'utilisateur fait toujours basculer.
      expect(depotCiteDansLeMessage('va dans D:\\Projets\\Contoso', ACTIF, existe)).toBe(
        'D:\\Projets\\Contoso'
      )
    } finally {
      rmSync(racine, { recursive: true, force: true })
    }
  })

  it('ne bascule pas sur une reprise automatique ecrite par Autowin', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    const reprise = `${ENTETE_REPRISE_AUTOMATIQUE} Ton tour précédent s’est terminé.\nDossier : D:\\Projets\\Contoso`
    expect(depotCiteDansLeMessage(reprise, ACTIF, existe)).toBeNull()
  })

  /*
   * MESSAGE COMPOSÉ PAR UN PLAN DE LOTS (2026-11-08). Le réveil du fil chef recopiait la preuve
   * de validation écrite par le chef (« D:\Projets\Contoso git status vide ») : le chef a quitté
   * son dépôt pour ce projet-là, avec la publication automatique de fin de tour allumée.
   * Le prompt d'un lot a le même défaut : un lot s'ouvre dans le dossier du chef, pas ailleurs.
   */
  it('ne bascule pas sur le reveil d un plan de lots qui cite un autre depot', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    const reveil =
      'RÉVEIL DU PLAN DE LOTS « Refonte » (plan-1) — message de l’app, pas de l’utilisateur.\n' +
      'Lots qui viennent de finir : lot 4 « Cadrer » : fait (validé par le chef : ' +
      'D:\\Projets\\Contoso git status vide), fil conv-2.'
    expect(depotCiteDansLeMessage(reveil, ACTIF, existe)).toBeNull()
  })

  it('ne bascule pas sur le prompt d un lot qui cite un autre depot', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    const prompt =
      'Lot 4 sur 5 du plan « Refonte », confié par le fil chef conv-1 (plan-1).\n' +
      'Alerte : une fin de tour pourrait envoyer D:\\Projets\\Contoso vers son serveur.'
    expect(depotCiteDansLeMessage(prompt, ACTIF, existe)).toBeNull()
  })

  /*
   * RÉVEIL DU TASK MANAGER (2026-11-09). La consigne d'une surveillance interdisait de toucher un
   * autre dépôt en le citant, et le réveil a fait basculer le fil dans ce dépôt-là. Le message est composé par
   * l'app (`buildWatchdogPrompt`), pas tapé par l'utilisateur à ce tour : ses chemins sont des données.
   * Entrée qui doit faire échouer : le dépôt cité par la consigne rendu comme dépôt de travail.
   */
  it('ne bascule pas sur le reveil d une surveillance du Task Manager qui cite un autre depot', () => {
    const existe = disque('D:\\Projets\\Contoso', 'D:\\Projets\\Contoso\\.git')
    const reveil = buildWatchdogPrompt(
      'Vérifie que les plans sont finis, puis lance /git. Interdit : toucher D:\\Projets\\Contoso.',
      {
        signature: 'chat-turn-done:conv-1',
        context: 'Source : événement interne Autowin « chat-turn-done »',
        depth: 0,
        rootSignature: 'chat-turn-done:conv-1',
        source: 'app-event',
        observedAt: 1_000
      }
    )
    expect(depotCiteDansLeMessage(reveil, ACTIF, existe)).toBeNull()
    // La même consigne tapée par l'utilisateur, sans l'enveloppe du réveil, bascule toujours.
    expect(depotCiteDansLeMessage('Interdit : toucher D:\\Projets\\Contoso.', ACTIF, existe)).toBe(
      'D:\\Projets\\Contoso'
    )
  })

  /*
   * Une copie ouverte par l'app (sous `.autowin-data`) n'est jamais l'autre projet que l'utilisateur
   * aurait oublié de ranger. Un fil rangé dans la copie de son chef (une copie que rien ne notait)
   * a cité la copie d'un run et y est parti travailler : elle n'est pas imbriquée dans CETTE copie-là.
   * Entrée qui doit faire échouer : la copie d'agent rendue comme dépôt cité.
   */
  it('ne bascule jamais vers une copie ouverte par l app, même hors du dossier actif', () => {
    const COPIE_DU_CHEF =
      'D:\\AutoWinOS\\.autowin-data\\autowin-os\\retours-de-tour\\essai__conv-1-1-1'
    const COPIE_D_AGENT =
      'D:\\AutoWinOS\\.autowin-data\\autowin-os\\worktrees\\5a94588848d48682\\agent__run-12795ca2f627-1'
    const existe = disque(
      COPIE_DU_CHEF,
      `${COPIE_DU_CHEF}\\.git`,
      COPIE_D_AGENT,
      `${COPIE_D_AGENT}\\.git`
    )
    const message = `/build Termine le correctif resté non publié dans ${COPIE_D_AGENT} : 13 fichiers.`
    expect(depotCiteDansLeMessage(message, COPIE_DU_CHEF, existe)).toBeNull()
  })
})
