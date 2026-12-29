// Le composant est découpé en fichiers voisins : la source lue les réunit.
import { lireSourceDuChatView } from './ChatView.source-complete'
import { describe, expect, it } from 'vitest'

import { deriveConversationState } from './chat-view-model'
import { lireFeuille } from '../feuille-resolue.harness'

/**
 * CONTRAT DES PASTILLES DE CONVERSATION (remake).
 *
 * Défaut vécu : `waiting`, `interrupted` et `cancelled` partageaient la MÊME
 * couleur (#ffb020) et `completed` héritait du cyan de `running` — quatre états, deux couleurs.
 * Une pastille qui ne distingue pas ne renseigne pas.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST SI LA CORRECTION EST FAUSSE : une CSS où deux clés
 * quelconques retombent sur la même couleur (p. ex. laisser `is-cancelled` groupé avec
 * `is-interrupted`, ou omettre `.is-completed` pour qu'il hérite du cyan de la base) — le test
 * de distinction ci-dessous compare les 6 couleurs deux à deux, il ne se contente pas de
 * chercher des sélecteurs.
 */

const feuille = lireFeuille('components/ChatView.css')
const css = feuille.texte
/** L'atome du spinner vit dans theme.css : c'est la SOURCE UNIQUE de l'animation « en cours ». */
const theme = lireFeuille('assets/theme.css').texte

/**
 * UNE COULEUR PEUT DESORMAIS VENIR D'UN JETON. ChatView.css n'ecrit plus ses couleurs en dur :
 * elles vivent dans theme.css, et theme-modes.css les redefinit pour les themes clairs. On les
 * RESOUT donc jusqu'a la valeur finale au lieu de les chercher telles quelles. L'exigence du test
 * ne bouge pas d'un pouce -- six etats, six couleurs distinctes -- seule la source a change.
 * Sans cette resolution, le test annoncerait « couleur manquante » alors que la couleur existe.
 */
const resoudreJeton = (valeur: string): string => {
  const brut = valeur.trim()
  const appel = /^var\((--[a-z0-9-]+)\)$/.exec(brut)
  if (!appel) return brut.toLowerCase()
  const definition = new RegExp(`^\\s*${appel[1]}:\\s*([^;]+);`, 'm').exec(theme)
  return definition ? resoudreJeton(definition[1]) : brut.toLowerCase()
}

/** Une couleur en dur OU un appel de jeton : les deux formes sont lues, puis resolues. */
const TEINTE = String.raw`(#[0-9a-fA-F]{3,8}|var\(--[a-z0-9-]+\))`

/** Couleur RÉSOLUE d'un état : sa règle propre, sinon la couleur de `.conversation-state`. */
function couleurEtat(key: string): string | null {
  const propre = css.match(
    new RegExp(`\\.conversation-state\\.is-${key}\\s*\\{[^}]*?\\bcolor:\\s*${TEINTE}`, 's')
  )
  if (propre) return resoudreJeton(propre[1])
  const base = css.match(
    new RegExp(String.raw`\.conversation-state\s*\{[^}]*?\bcolor:\s*` + TEINTE, 's')
  )
  return base ? resoudreJeton(base[1]) : null
}

const ETATS = ['running', 'completed', 'failed', 'interrupted', 'cancelled', 'waiting'] as const

describe('pastilles de conversation — chaque état a sa propre couleur', () => {
  it('les 6 états signifiants portent chacun une couleur explicite', () => {
    for (const key of ETATS) {
      expect(couleurEtat(key), `couleur manquante pour is-${key}`).toMatch(/^#[0-9a-f]{3,8}$/)
    }
  })

  it('aucune couleur n’est partagée par deux états (le défaut vécu)', () => {
    const paires: string[] = []
    for (let i = 0; i < ETATS.length; i += 1) {
      for (let j = i + 1; j < ETATS.length; j += 1) {
        if (couleurEtat(ETATS[i]) === couleurEtat(ETATS[j])) {
          paires.push(`${ETATS[i]} = ${ETATS[j]} (${couleurEtat(ETATS[i])})`)
        }
      }
    }
    expect(paires, `états indiscernables : ${paires.join(', ')}`).toEqual([])
  })

  it('`completed` ne réutilise pas le cyan de `running`', () => {
    expect(couleurEtat('completed')).not.toBe(couleurEtat('running'))
  })

  it('l’animation reste réservée au travail EN COURS, et se coupe en reduced-motion', () => {
    // L'etat EN COURS n'est plus un pseudo-element anime : il rend le composant <Spinner/>
    // (.aw-atom), le MEME atome que partout ailleurs dans l'app. La pastille etait le dernier
    // endroit a recopier un atome CSS a bordures, d'ou un indicateur qui ne ressemblait a aucun
    // autre. On verrouille donc la SOURCE UNIQUE, pas la copie.
    const tsx = lireSourceDuChatView()
    expect(tsx).toMatch(/conversationState\.key === 'running' \? \(\s*<Spinner/s)
    expect(theme).toMatch(/\.aw-atom__rot\s*\{[^}]*animation:\s*aw-atom-spin/s)
    for (const key of ['completed', 'failed', 'interrupted', 'cancelled']) {
      const animation = feuille.valeur(`.conversation-state.is-${key}`, 'animation')
      expect(animation, `is-${key} ne doit pas s'animer`).toBeUndefined()
    }
    // L'attente et la question s'animent aussi (ChatView.style.test.ts), sauf mouvement réduit.
    for (const key of ['waiting', 'asking'])
      expect(
        feuille.valeur(
          `.conversation-state.is-${key}`,
          'animation',
          '@media (prefers-reduced-motion: reduce)'
        ),
        key
      ).toBe('none')
    // PLUS DE reduced-motion SUR LE SPINNER — decision du 2026-08-28, verrouillee en sens
    // inverse par assets/spinner-motion.test.ts : le spinner est un indicateur d'ETAT, pas un
    // effet decoratif. Fige, il affirmerait faussement que rien ne tourne.
  })

  it('la pastille porte une INFO-BULLE au survol, dans les DEUX branches de rendu', () => {
    // Defaut vecu : `title` n'existait que sur la pastille statique. L'etat EN COURS
    // rend un <Spinner/>, qui ne recevait qu'un `label` — lu par les lecteurs d'ecran, invisible
    // a la souris. Une couleur muette oblige a venir demander ce qu'elle veut dire.
    const tsx = lireSourceDuChatView()
    // Le texte de l'info-bulle : libelle + explication, la meme chaine pour les deux branches.
    expect(tsx).toMatch(
      /const stateDescription = `\$\{conversationState\.label\} — \$\{conversationState\.detail\}`/
    )
    const spinner = tsx.match(/<Spinner\b[^>]*className="conversation-state is-running"[\s\S]*?\/>/)
    expect(spinner?.[0] ?? '', 'le spinner « en cours » doit porter title').toMatch(
      /title=\{stateDescription\}/
    )
    const pastille = tsx.match(/<span\s+className=\{`conversation-state is-\$\{[\s\S]*?\/>/)
    expect(pastille?.[0] ?? '', 'la pastille statique doit porter title').toMatch(
      /title=\{stateDescription\}/
    )
  })

  it('la cible de survol est ÉLARGIE : un point de 7px ne se vise pas', () => {
    // Sans cela l'info-bulle existe dans le DOM mais ne sort jamais : mesure au survol le
    // 2026-09-04, deux tentatives sur le point lui-meme, aucune bulle. Le disque reste 7px.
    const bloc = css.match(/\.conversation-state::after\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(bloc, 'zone de survol elargie absente').toMatch(/position:\s*absolute/)
    expect(bloc).toMatch(/inset:\s*-\d+px/)
    expect(css).toMatch(/\.conversation-state\s*\{[^}]*width:\s*7px/s)
  })

  it('pastille et spinner partagent une CASE FIXE de la largeur du spinner (titres alignés)', () => {
    // Defaut vecu (2026-10-10) : chaque indicateur prenait sa largeur propre — le
    // spinner 18px, la pastille 11px — donc le titre ne demarrait pas au meme x, et le spinner,
    // cale a gauche, avait son centre ~3,5px a droite de celui des pastilles.
    // ENTREE QUI DOIT FAIRE ECHOUER : retirer la case, ou changer `size` du spinner sans elle.
    const tsx = lireSourceDuChatView()
    const taille = /<Spinner\s+size=\{(\d+)\}\s+className="conversation-state is-running"/.exec(
      tsx
    )?.[1]
    expect(taille, 'taille du spinner « en cours » introuvable').toBeDefined()
    // Les DEUX branches (spinner et pastille) vivent dans la case.
    expect(tsx).toMatch(
      /<span className="conv-state-slot">\s*\{conversationState\.key === 'running' \?[\s\S]*?<Spinner[\s\S]*?: \([\s\S]*?className=\{`conversation-state is-/
    )
    const bloc = css.match(/\.conv-state-slot\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(bloc).toMatch(/place-items:\s*center/)
    expect(bloc).toMatch(/flex:\s*none/)
    expect(bloc).toMatch(new RegExp(`width:\\s*${taille}px`))
  })

  it('chaque clé produite par le modèle a une couleur (aucun état orphelin)', () => {
    const cles = new Set(
      [
        deriveConversationState({ busy: true, messageCount: 1 }).key,
        deriveConversationState({ busy: false, messageCount: 1, lastMessageRole: 'user' }).key,
        deriveConversationState({
          busy: false,
          messageCount: 2,
          lastMessageRole: 'assistant',
          lastAssistantStatus: 'failed'
        }).key,
        deriveConversationState({
          busy: false,
          messageCount: 2,
          lastMessageRole: 'assistant',
          lastAssistantStatus: 'interrupted'
        }).key,
        deriveConversationState({
          busy: false,
          messageCount: 2,
          lastMessageRole: 'assistant',
          lastAssistantStatus: 'cancelled'
        }).key,
        deriveConversationState({
          busy: false,
          messageCount: 2,
          lastMessageRole: 'assistant',
          lastAssistantStatus: 'completed'
        }).key,
        // LIMITE DE CE TEST, a connaitre : cette liste est ENUMEREE A LA MAIN, elle ne derive pas
        // les cles du type `ConversationStateKey`. Un etat ajoute au modele lui reste donc INVISIBLE
        // tant que personne ne l'inscrit ici — verifie le 2026-08-25 : `asking` est passe au travers
        // sans aucune couleur CSS. Ce n'est pas le garde de couplage automatique qu'il parait etre.
        // Ajouter un etat au modele impose d'ajouter sa ligne ci-dessous.
        deriveConversationState({
          busy: false,
          messageCount: 2,
          lastMessageRole: 'assistant',
          lastAssistantStatus: 'completed',
          asksUser: true
        }).key
      ].filter((k) => k !== 'empty')
    )
    for (const key of cles) {
      expect(css, `aucune règle CSS pour is-${key}`).toMatch(
        new RegExp(`\\.conversation-state\\.is-${key}\\b`)
      )
    }
  })
})
