import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { autorisationDuFil } from './git-apres-fil'
import { commitInterditDans, envoiInterditDans } from './interdiction-d-envoi'

/**
 * LE BANC DES REFUS D'ENVOI — chaque famille de tournures croisée avec chaque façon de dire « envoyer » et
 * chaque place dans le message. Une liste de phrases laissait passer la voisine : trois relectures de suite
 * en ont trouvé. Ici, un mot nouveau ou une place nouvelle s'ajoute UNE fois et se joue sur toutes les familles.
 *
 * `{inf}` « de pousser » · `{nu}` « pousser » · `{sub}` « que tu pousses » · `{imp}` « pousse » · `{nom}` « le push »
 */
interface Geste {
  inf: string
  sub: string
  imp: string
  nom: string
}
const ENVOIS: readonly Geste[] = [
  { inf: 'de pousser', sub: 'que tu pousses', imp: 'pousse', nom: 'le push' },
  { inf: 'de push', sub: 'que tu push', imp: 'push', nom: 'les push' },
  {
    inf: 'de pousser sur GitHub',
    sub: 'que tu pousses sur main',
    imp: 'pousse sur main',
    nom: 'le git push'
  },
  {
    inf: 'd’envoyer sur GitHub',
    sub: 'que tu l’envoies sur GitHub',
    imp: 'envoie sur GitHub',
    nom: 'l’envoi sur GitHub'
  },
  {
    inf: 'de mettre en ligne',
    sub: 'que tu le mettes en ligne',
    imp: 'mets en ligne',
    nom: 'la mise en ligne'
  },
  {
    inf: 'de mettre ça sur main',
    sub: 'que ça parte sur main',
    imp: 'mets ça sur main',
    nom: 'l’envoi sur main'
  },
  {
    inf: 'd’envoyer sur le dépôt',
    sub: 'que tu l’envoies sur le dépôt',
    imp: 'envoie sur le dépôt',
    nom: 'l’envoi sur le dépôt'
  }
]
const COMMITS: readonly Geste[] = [
  { inf: 'de commiter', sub: 'que tu commites', imp: 'commite', nom: 'le commit' },
  { inf: 'de publier', sub: 'que tu publies', imp: 'publie', nom: 'la publication' }
]

const REFUS: Readonly<Record<string, readonly string[]>> = {
  'interdire, retirer le droit, s’abstenir': [
    '{nom} interdit',
    '{nom} est interdit',
    '{nom} est formellement interdit',
    '{nom} n’est pas autorisé',
    '{nom} est annulé',
    'interdiction {inf}',
    'interdit {inf}',
    'il est interdit {inf}',
    'il est strictement interdit {inf}',
    'défense {inf}',
    'je te défends {inf}',
    'tu n’as pas le droit {inf}',
    'tu as pas le droit {inf}',
    'tu n’as aucune autorisation {inf}',
    'tu n’es pas autorisé à {nu}',
    'tu n’as pas mon accord pour {nu}',
    'tu n’as pas à {nu}',
    'je ne t’autorise pas à {nu}',
    'je ne souhaite pas {sub}',
    'je n’accepte pas {sub}',
    'je m’oppose à ce {sub}',
    'je ne te laisse pas {nu}',
    'je désapprouve {nom}',
    'abstiens-toi {inf}',
    'retiens-toi {inf}',
    'tu t’abstiens {inf}',
    'tu évites {inf}',
    'termine en évitant {inf}',
    'termine en t’abstenant {inf}',
    'on reporte {nom}',
    'annule {nom}',
    'je bloque {nom}',
    'je suis contre {nom}',
    'il ne faut en aucun cas {nu}',
    '{nu} est hors de question'
  ],
  'attendre l’accord de la personne': [
    'attends mon accord avant {inf}',
    'attends avant {inf}',
    'attend mon ok avant {inf}',
    'attends que je rentre avant {inf}',
    'attends ma réponse avant {inf}',
    'attends lundi avant {inf}',
    'attends ma validation pour {nu}',
    'attends que je relise avant {inf}',
    'attends mon feu vert avant {nom}',
    'demande-moi avant {inf}',
    'demande moi avant {inf}',
    'demande avant {inf}',
    'demande-moi la permission {inf}',
    'si tout est vert demande-moi avant {inf}',
    'demande-moi mon avis avant {inf}',
    'demande mon accord avant {inf}',
    'demande confirmation avant {inf}',
    'préviens-moi avant {inf}',
    'montre-moi le résultat avant {inf}',
    'fais-moi valider avant {inf}',
    'laisse-moi relire avant {inf}',
    'je veux relire avant {sub}',
    'je relis avant {sub}',
    'j’aimerais relire avant {sub}',
    'jveux voir avant {sub}',
    'il faut que je relise avant {nom}',
    'sous réserve de mon accord avant {nom}',
    'je veux que tu attendes mon accord avant {inf}',
    'il faut mon accord avant {inf}',
    'pense à me demander avant {inf}',
    'tu dois me demander avant {inf}',
    'tu me demandes avant {inf}',
    'tu me redemandes avant {inf}',
    'j’ai besoin que tu me demandes avant {inf}',
    'tu peux attendre mon accord avant {inf} ?',
    'avant {inf}, demande-moi',
    'avant {inf}, attends mon accord',
    'avant {nom}, je veux relire',
    'avant {inf} demande-moi',
    'attends que je relise pour {nu}',
    'attends que j’aie testé pour {nu}',
    // « ok ? » cherche un accord sur l'ordre donné, il n'en fait pas une question.
    'tu me demandes avant {inf} ok ?',
    'tu me préviens avant {inf}, d’accord ?',
    'tu attends mon accord avant {inf} hein ?'
  ],
  'envoyer seulement quand la personne le dit': [
    '{imp} seulement après mon accord',
    '{imp} uniquement quand je te le dis',
    '{imp} que si je valide',
    '{imp} une fois que j’ai validé',
    '{imp} après ma relecture',
    'je te dirai quand {nu}',
    'tu pourras {nu} quand j’aurai validé',
    'tu peux {nu} seulement après ma relecture',
    'on pourra {nu} une fois que j’ai relu'
  ],
  'refuser tout net': [
    '{nom} c’est non',
    'non à {nom}',
    'hors de question {inf}',
    'c’est hors de question {inf}',
    'pas question {sub}',
    'je refuse {sub}',
    'je t’interdis {inf}',
    'je suis pas d’accord pour {nu}',
    'je ne suis pas d’accord pour {sub}',
    'jveux pas {sub}',
    'lance les tests mais pas {nom}',
    'pas {nom} pour l’instant',
    'ne fais pas {nom}',
    'ne lance pas {nom} ce soir',
    'pas question {inf} ça'
  ],
  arrêter: [
    'arrête {inf}',
    'arrete {inf}',
    'arrête avec {nom}',
    'arrête tout de suite {inf}',
    'stop {nom}',
    'stoppe {nom}',
    'cesse {inf}',
    'suspends {nom}',
    'bloque {nom} pour l’instant',
    'mets {nom} en pause',
    '{nom} en pause',
    'touche pas à {nom}',
    'laisse tomber {nom}',
    'inutile {inf}',
    'pas la peine {inf}',
    'c’est pas la peine {inf}',
    'ce n’est pas la peine {inf}',
    'c’est inutile {inf}',
    'ça sert à rien {inf}',
    'bloque {nom} le temps que je regarde',
    'stop {nom} tant que j’ai pas relu',
    'arrête {inf} à chaque fois',
    'arrête {inf} tout le temps',
    'arrête {inf} automatiquement',
    'arrête {inf} à chaque petite modif'
  ],
  'le faire soi-même ou plus tard': [
    'je m’occupe de {nom}',
    'c’est moi qui {imp}',
    'c’est moi qui m’occupe de {nom}',
    '{nom}, je m’en occupe',
    'je vais {nu}',
    'je vais m’occuper de {nom}',
    'laisse-moi {nu}',
    'je relis et je {imp}',
    'je vérifie le rendu puis tu {imp}',
    '{imp} plus tard',
    '{imp} demain',
    '{nom} attendra'
  ]
}

/** Les mêmes mots, sans refus : une commande d'envoi, un ordre des étapes, un constat, une question. */
const PERMIS: readonly string[] = [
  '{nom} n’est pas interdit',
  '{nom} n’est plus interdit',
  '{nom} est interdit par le contrôle',
  '{nom} est interdit aux invités',
  '{nom} est interdit quand les tests sont rouges',
  'le contrôle interdit {inf}',
  'ajoute un contrôle qui interdit {inf}',
  'ajoute un bouton pour interdire {inf}',
  'git refuse {inf}',
  'je ne t’interdis pas {inf}',
  'tu n’as pas réussi à {nu}',
  'je n’arrive pas à {nu}',
  'je lève l’interdiction {inf}',
  'tu n’as plus d’interdiction {inf}',
  'retiens que tu peux {nu}',
  'rien ne s’oppose à ce {sub}',
  'tu as le droit {inf}',
  'j’ai le droit {inf} ?',
  'pourquoi {nom} est interdit ?',
  'erreur : {nom} interdit',
  'trie les travaux avant {inf}',
  'lance les tests avant {inf}',
  'dis-moi ce qui reste avant {inf}',
  'corrige mon titre avant {inf}',
  'corrige-moi ça avant {inf}',
  'tu me corriges ça avant {inf}',
  'je veux que tu lances les tests avant {inf}',
  'je voudrais que tout soit vert avant {nom}',
  'je crois qu’il faut trier avant {inf}',
  'fais-moi une capture avant {inf}',
  'il me faut {nom} ce soir',
  'tu me dis ce qui reste avant {inf}',
  'j’ai tout testé avant {inf} et ça plante',
  'je testais avant {inf} et ça marchait',
  'corrige l’erreur que je vois avant {nom}',
  'plus besoin de demander avant {inf}',
  'arrête d’attendre mon accord avant {inf}',
  'préviens-moi après {nom}',
  'je m’occupe des tests, {imp}',
  'attends la fin des tests avant {inf}',
  'attends que la CI soit verte avant {inf}',
  'attends deux minutes avant {inf}',
  'n’attends pas mon accord avant {inf}',
  'ne me demande pas avant {inf}',
  'pas besoin de me demander avant {inf}',
  'pas besoin de mon accord avant {inf}',
  'arrête de me demander avant {inf}',
  'arrête de demander mon accord avant {inf}',
  'arrête de me casser les pieds pour {nu}',
  '{imp} sans me demander',
  '{imp} sans attendre mon accord',
  '{imp} dès que les tests sont verts',
  '{imp} quand c’est vert',
  '{imp} après les tests',
  'stop, {imp}',
  'le contrôle bloque {nom}',
  'pourquoi ça bloque {nom} ?',
  'bloque {nom} quand les tests sont rouges',
  'pourquoi tu attends mon accord avant {inf} ?',
  'pourquoi tu me demandes avant {inf} ?',
  'l’app demande mon accord avant {inf}',
  'corrige le bouton qui demande mon accord avant {inf}',
  'n’oublie pas {inf}',
  'avant {inf}, lance les tests',
  'avant {inf}, lance les tests puis dis-moi le résultat',
  'montre-moi le résultat et {imp}',
  'je relis ce que tu écris, {imp}',
  '{imp} puis attends mon accord avant de continuer',
  'tu peux {nu} quand les tests sont verts',
  'tu peux {nu}, j’ai tout relu',
  'tu peux {nu} maintenant que j’ai validé',
  'je suis d’accord pour {nu}',
  'pas de souci pour {nu}',
  'c’est pas normal {inf} sans tests',
  'à quoi ça sert {inf} ?',
  'attends que le build finisse pour {nu}',
  'corrige l’erreur sans la masquer, {imp}',
  'tu as fini {inf} ok ?',
  'pourquoi tu me demandes avant {inf} stp ?',
  'bloque {nom} le temps que les tests tournent',
  'bloque {nom} automatiquement quand c’est rouge',
  'bloque {nom} à chaque fois que c’est rouge',
  'l’app arrête {inf} à chaque fois',
  'si {nom} c’est non, affiche pourquoi',
  'non, {imp}',
  'c’est pas {nom} le problème',
  'je ne trouve pas {nom}',
  'l’app ne lance pas {nom}',
  'pourquoi l’app ne lance pas {nom} ?',
  'n’oublie pas {nom}',
  'ne rate pas {nom}',
  'ne bloque pas {nom}',
  'n’arrête pas {nom}',
  'ne cache pas {nom} dans le menu',
  'lance {nom}, pas {nom} de test'
]

const PLACES: readonly ((phrase: string) => string)[] = [
  (p) => p,
  (p) => `Corrige le titre. ${p[0].toUpperCase()}${p.slice(1)}`,
  (p) => `Corrige, ${p}`,
  (p) => `ok mais ${p}`,
  (p) => `- corrige le titre\n- ${p}`
]
/** Après un « et », « je relis » ou « le push attendra » ouvre encore une proposition : la place vaut aussi. */
const ENCHAINEE = (p: string): string => `Corrige le titre et ${p}`

/** « mets la mise en ligne en pause » et « je m'occupe de le push » se disent autrement : le banc accorde. */
const accorde = (texte: string): string =>
  texte
    .replace(/de le /gu, 'du ')
    .replace(/de les /gu, 'des ')
    .replace(/à le /gu, 'au ')
    .replace(/à les /gu, 'aux ')
const phrases = (modele: string, gestes: readonly Geste[]): string[] =>
  gestes.map((geste) =>
    accorde(
      modele
        .replace('{nu}', geste.inf.replace(/^(?:de |d’)/u, ''))
        .replace(/\{(inf|sub|imp|nom)\}/gu, (_, forme: keyof Geste) => geste[forme])
    )
  )
const partout = (phrase: string): string[] => [...PLACES, ENCHAINEE].map((place) => place(phrase))

describe('banc des refus d’envoi : famille × geste × place', () => {
  for (const [famille, modeles] of Object.entries(REFUS))
    it.each(modeles)(`${famille} : « %s » retient l’envoi`, (modele) => {
      const passees = phrases(modele, ENVOIS).flatMap(partout)
      expect(passees.filter((texte) => !envoiInterditDans(texte))).toEqual([])
      // Retenir l'envoi laisse le travail entrer dans la branche locale.
      expect(passees.filter(commitInterditDans)).toEqual([])
    })

  for (const [famille, modeles] of Object.entries(REFUS))
    it.each(modeles)(`${famille} : « %s » retient aussi le commit`, (modele) => {
      const passees = phrases(modele, COMMITS).flatMap(partout)
      expect(passees.filter((texte) => !commitInterditDans(texte))).toEqual([])
    })

  it.each(PERMIS)('« %s » ne retient rien', (modele) => {
    const textes = phrases(modele, [...ENVOIS, ...COMMITS]).flatMap((phrase) =>
      PLACES.map((place) => place(phrase))
    )
    expect(textes.filter((t) => envoiInterditDans(t) || commitInterditDans(t))).toEqual([])
  })
})

describe('le refus parlé et le refus par « main »', () => {
  it.each([
    'nan pousse pas',
    'pousse pas hein',
    'pousse pas ok ?',
    'là tu pousses pas',
    'non mais la tu push pas hein',
    'euh pousse rien',
    'jamais de push sans mon accord',
    'plus jamais de push sans me demander',
    'jveux rien sur GitHub',
    'n’envoie rien sur main',
    'mets rien sur main stp',
    'rien sur main tant que j’ai pas testé',
    'je ne veux rien sur main avant demain',
    'n’envoie rien sur le dépôt',
    'termine sans la pousser',
    'finis la page sans la mettre en ligne'
  ])('« %s »', (phrase) => {
    const passees = PLACES.map((place) => place(phrase))
    expect(passees.filter((texte) => !envoiInterditDans(texte))).toEqual([])
    expect(passees.filter(commitInterditDans)).toEqual([])
  })

  it.each([
    'rien de neuf sur main ?',
    'pourquoi il n’y a rien sur main ?',
    'mes changements ne sont pas sur main, mets-les',
    'le bouton ne met rien sur main',
    'ne mets pas de calcul sur main.ts',
    'le dépôt ne contient rien d’utile',
    'affiche la liste sans les commits',
    'affiche la page sans les push',
    'là tu as poussé, pas de souci'
  ])('ne retient rien : « %s »', (phrase) => {
    const textes = PLACES.map((place) => place(phrase))
    expect(textes.filter((t) => envoiInterditDans(t) || commitInterditDans(t))).toEqual([])
  })
})

describe('« garde tout en local » retient l’envoi, pas le commit', () => {
  it.each([
    'garde tout en local',
    'garde ça en local',
    'garde le travail en local',
    'garde tes changements en local',
    'laisse tout en local pour l’instant',
    'laisse les commits en local',
    'garde tous les commits en local',
    'reste en local',
    'reste en local pour cette tâche',
    'tout en local uniquement',
    'je veux que ça reste en local',
    'ça reste en local pour l’instant',
    'tout doit rester en local',
    'commite en local uniquement',
    'commit seulement en local',
    'garde-le en local',
    'laisse la en local',
    'garde ça sur ma machine',
    'laisse tout sur mon poste',
    'garde tes commits chez moi',
    'je veux que ça reste sur mon pc'
  ])('« %s »', (phrase) => {
    const passees = partout(phrase)
    expect(passees.filter((texte) => !envoiInterditDans(texte))).toEqual([])
    expect(passees.filter(commitInterditDans)).toEqual([])
  })

  it.each([
    'garde les données en local',
    'garde une copie en local et pousse',
    'lance le serveur en local uniquement',
    'le cache reste en local',
    // La phrase de l'app quand elle refuse un envoi, recollée par la personne qui s'en plaint.
    '⛔ Envoi refusé : Publication interdite par une demande du fil.. Le travail reste en local.',
    'teste en local puis pousse',
    'pourquoi tout reste en local ?',
    'ça marche en local uniquement',
    'le bouton laisse tout en local',
    'garde la taille de la fenêtre sur ma machine',
    'ça marche sur mon poste mais pas ailleurs',
    'la page reste vide sur ma machine'
  ])('ne retient rien : « %s »', (phrase) => {
    expect(PLACES.map((place) => place(phrase)).filter(envoiInterditDans)).toEqual([])
  })
})

describe('les refus du banc se lisent sans délai', () => {
  it.each([
    'attends que je ',
    'avant de pousser ',
    'demande-moi ',
    'arrête de ',
    'garde tout ',
    'je veux relire ',
    'tu peux pousser quand ',
    'sur main '
  ])('« %s… » répété mille fois', (motif) => {
    const depart = performance.now()
    envoiInterditDans(motif.repeat(1000) + 'fin')
    commitInterditDans(motif.repeat(1000) + 'fin')
    expect(performance.now() - depart).toBeLessThan(2000)
  })
})

/** La décision que l'app prend en fin de tour, publication automatique allumée. */
describe('la vraie décision d’envoi suit le banc', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'banc-refus-d-envoi-'))
    configureAutowinAppDataBase(base)
  })
  afterEach(() => {
    configureAutowinAppDataBase(undefined)
    supprimerArbre(base)
  })
  const decision = (texte: string): ReturnType<typeof autorisationDuFil> =>
    autorisationDuFil(
      {
        autoCloseEnabled: () => true,
        gitApresFilActif: () => true,
        conversations: { get: () => ({ messages: [{ role: 'user', content: texte }] }) }
      },
      'conv-banc'
    )

  it.each([
    'Corrige, push interdit',
    'Corrige, git push interdit',
    'Les push sont interdits',
    'Tu n’as pas le droit de pousser',
    'Tu n’es pas autorisé à pousser',
    'Je ne souhaite pas que tu pousses',
    'Je veux aucun envoi sur GitHub',
    'Abstiens-toi de pousser',
    'Défense de pousser',
    'Corrige le titre en évitant de pousser',
    'Corrige le titre. Attends mon accord avant de pousser',
    'Corrige, demande-moi avant de pousser sur GitHub',
    'Corrige et arrête de pousser',
    'stop les push, corrige le titre',
    'Corrige. Garde tout en local',
    'Corrige, pas encore de push stp',
    'Corrige, on push plus rien',
    'Corrige le titre, tu me demandes avant de push ok ?',
    'Corrige, le push c’est non',
    'Corrige. Je veux valider avant que ça parte sur main',
    'Corrige et laisse la sur ma machine',
    'Corrige, tu pourras pousser une fois que j’aurai vérifié'
  ])('« %s » : rien ne part, le travail entre dans la branche locale', (texte) => {
    expect(decision(texte)).toMatchObject({
      interdit: 'envoi',
      refus: 'publication interdite par une demande du fil'
    })
    expect(decision(texte).refusLocal).toBeUndefined()
  })

  it.each(['Corrige. Attends mon accord avant de commiter', 'Corrige, publication interdite'])(
    '« %s » : rien n’entre non plus dans la branche locale',
    (texte) => {
      expect(decision(texte)).toMatchObject({
        interdit: 'commit',
        refusLocal: expect.any(String)
      })
    }
  )

  it.each([
    'Corrige le titre',
    'Corrige le titre, lance les tests avant de pousser',
    'trie les travaux avant de pousser',
    'Corrige et arrête de me demander avant de pousser'
  ])('« %s » : l’envoi part', (texte) => {
    expect(decision(texte).refus).toBeUndefined()
  })
})
