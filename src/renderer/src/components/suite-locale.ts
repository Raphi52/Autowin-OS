/**
 * UNE SUITE PART SEULE SI CHACUN DE SES GESTES EST COMPRIS, ET LOCAL.
 *
 * Une liste de mots interdits laisse toujours passer le synonyme suivant : « Relis le rapport et
 * adresse-le au client » partait parce que « adresser » n'y était pas. La lecture est donc inversée :
 * la suite est découpée en gestes, et ce qui n'est pas reconnu attend la personne. Un verbe inconnu
 * suffit, où qu'il soit dans la phrase, comme l'objet inconnu d'un geste qui modifie ou un
 * destinataire. Compléter `suite-locale-mots.ts` rend un envoi possible, un oubli coûte un clic.
 */
import { normaliserPisteCible } from '../../../shared/scout-cible-lecture'
import {
  ADVERBES,
  COMMANDES,
  CONSULTABLES,
  CONTENANTS,
  COORDINATIONS,
  DESTINATIONS,
  DETERMINANTS,
  LOCAUX,
  MODAUX,
  NOMS_EN_R,
  PREPOSITIONS,
  PRONOMS,
  QUALIFICATIFS,
  RETIRABLES,
  SUBORDONNANTS,
  VERBES,
  type Classe
} from './suite-locale-mots'

type Genre = 'mot' | 'technique' | 'citation' | 'nombre' | 'coupure' | 'externe'
interface Jeton {
  genre: Genre
  brut: string
  nu: string
  /** Les pronoms accrochés au verbe : « adresse-le » donne ['le']. */
  pronoms: string[]
}
interface Geste {
  classe: Classe
  /** Rang du verbe dans la suite. Son complément court jusqu'au prochain ordre. */
  rang: number
  /** « pour … », « après avoir … » : il dépend d'un ordre, dont il ne ferme pas le complément. */
  dependant: boolean
  pronoms: string[]
}

/* ---------------------------------------------------------------- découpage en jetons */

const EXTENSION =
  /\.(?:[cm]?[jt]sx?|jsonl?|md|txt|css|html?|ps1|psm1|py|sh|ya?ml|toml|xml|csv|sql|cs|csproj|sln|razor|xaml|log|png|jpe?g|svg|exe|dll|bat|patch|diff|gitignore)(?::\d+(?:[-:]\d+)?)?$/iu
const RACINE =
  /^(?:\.{0,2}[\\/]|~[\\/]|[a-z]:[\\/]|(?:src|scripts|skills|docs|tests?|dist|out|\.\w[\w-]*)[\\/])/iu
const COMMANDE = /^\/[a-z][\w-]*$/u
// Le nom d'hôte doit être entier : ni « localhost.exemple.fr » ni « localhost@site ».
const ADRESSE_LOCALE = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/iu
const ADRESSE = /(?:\b[a-z][\w+.-]*:)?[\\/]{2}[^\s"'«»“”]+|\b(?:www\.|[\w.]+@)\w/giu

/** Une adresse reste une destination même entre guillemets, dans un lien ou dans une condition. */
function adresseExterne(texte: string): boolean {
  for (const [adresse] of texte.matchAll(ADRESSE)) {
    if (!ADRESSE_LOCALE.test(adresse)) return true
  }
  return false
}
const ACCROCHES =
  /^(.+?)((?:-(?:t-)?(?:le|la|les|lui|leur|moi|toi|nous|vous|y|en|tu|je|ce|ils?|elles?|on))+)$/iu
/** Sa casse ressemble à du code, mais c'est un service du dehors. */
const SERVICE =
  /^(?:github|gitlab|linkedin|youtube|sharepoint|onedrive|whatsapp|paypal|azure|jira|slack|teams|outlook|facebook|instagram|discord|confluence|notion|trello)$/iu
/** Un geste laissé à la personne, une réponse donnée à sa place, un blanc qu'elle doit remplir. */
const A_LA_PERSONNE = new RegExp(
  [
    /(?<!\p{L})toi-m[êe]me(?!\p{L})/u.source,
    /^\s*voici\s+(?:mon|ma|mes|nos|notre)\s/u.source,
    /(?:^|[\s"'«(])<\p{L}[\p{L}\s_'’-]{0,30}>|(?<![\w)])\[\p{L}[\p{L}\s'’-]{0,30}\](?!\()/u.source,
    /(?:^|[\s\\/"'`(])\.env(?:\.\w+)?(?![\w-])/u.source
  ].join('|'),
  'iu'
)
const MESURE = /^\d[\d.,h:/-]*(?:h\d*|e|er|eme|x|%|px|ms|s|min|go|mo|ko)?$/iu

/** Un chemin, un identifiant de code, une option : le nom d'une chose du projet. */
function estTechnique(mot: string): boolean {
  if (ACCROCHES.test(mot) || SERVICE.test(mot)) return false
  return (
    ADRESSE_LOCALE.test(mot) ||
    EXTENSION.test(mot) ||
    /^[A-Z]\/[A-Z]$/u.test(mot) ||
    RACINE.test(mot) ||
    (mot.match(/[\\/]/gu) ?? []).length > 1 ||
    /^(?:[A-Z]|--?[a-z][\w-]*|#\w+|\.[A-Z]{2,}|\.[a-z][\w-]+|%\w+%.*)$/u.test(mot) ||
    /[a-z\d][A-Z]|_|[()=<>{}[\]$*]/u.test(mot) ||
    (/\d/u.test(mot) && /[a-z]/iu.test(mot) && !MESURE.test(mot))
  )
}

const jeton = (genre: Genre, brut: string, pronoms: string[] = []): Jeton => ({
  genre,
  brut,
  nu: normaliserPisteCible(brut),
  pronoms
})

function jetonsDuMot(mot: string): Jeton[] {
  if (!mot) return []
  if (estTechnique(mot)) return [jeton('technique', mot)]
  if (MESURE.test(mot)) return [jeton('nombre', mot)]
  const separe = /^(.*?)(?:--?>|[/+&|=→,;:…]|\.(?=\p{L}))(.*)$/u.exec(mot)
  if (separe) return [...jetonsDuMot(separe[1]), jeton('coupure', ','), ...jetonsDuMot(separe[2])]
  if (!/[\p{L}\p{N}]/u.test(mot)) return [jeton('coupure', ',')]
  if (ADVERBES.has(normaliserPisteCible(mot))) return [jeton('mot', mot)]
  const elision = /^((?:jus|lors|puis|quel)?qu'|[cdjlmnst]')(.+)$/iu.exec(mot)
  if (elision) return [jeton('mot', elision[1]), ...jetonsDuMot(elision[2])]
  const accroche = ACCROCHES.exec(mot)
  if (!accroche) return [jeton('mot', mot)]
  const pronoms = normaliserPisteCible(accroche[2]).split('-')
  return [
    jeton(
      'mot',
      accroche[1],
      pronoms.filter((p) => p && p !== 't')
    )
  ]
}

function lireJetons(suite: string): Jeton[] {
  const jetons: Jeton[] = []
  const texte = suite.normalize('NFC').replace(/[’ʼ]/gu, "'")
  for (const [brut] of texte.matchAll(/«[^»]*»|“[^”]*”|"[^"]*"|\n|[^\s«»“”"]+/gu)) {
    if (adresseExterne(brut)) return [jeton('externe', brut)]
    if (/^[«“"]/u.test(brut)) {
      jetons.push(jeton('citation', brut.slice(1, -1).trim()))
      continue
    }
    if (/^[([{\n]/u.test(brut)) jetons.push(jeton('coupure', brut[0]))
    jetons.push(
      ...(COMMANDE.test(brut)
        ? [jeton('technique', brut)]
        : jetonsDuMot(brut.replace(/^[([{*]+(?=.)/u, '').replace(/[.,;:!?)\]}*…]+$/u, '')))
    )
    if (/[.!?]$/u.test(brut)) jetons.push(jeton('coupure', '.'))
    else if (/[,;:)\]}…\n]$/u.test(brut)) jetons.push(jeton('coupure', ','))
  }
  return jetons
}

/* ---------------------------------------------------------------- découpage en gestes */

const mot = (j: Jeton | undefined): string => (j?.genre === 'mot' ? j.nu : '')
const dansUn = (listes: readonly ReadonlySet<string>[], nu: string): boolean =>
  listes.some((liste) => liste.has(nu))

const CLITIQUES = new Set(
  "le la les l' lui leur nous vous y en me m' te t' se s' ne n' pas plus tout rien bien aussi".split(
    ' '
  )
)
/** Fait « à lui », « à eux » : quelqu'un d'autre reçoit. */
const DATIFS = new Set(['lui', 'leur', 'nous', 'vous', 'toi'])
const SUJETS_ACCROCHES = /^(?:ils?|elles?|on|je|ce|tu)$/u
const INFINITIF = /(?:er|ir|[ao]ire|ire|[tn]dre|rdre|udre|ttre|aitre|ivre|clure)$/u
/** « crée » finit comme un participe, mais c'est un ordre. */
const PARTICIPE = /(?<!^(?:re)?cr)(?:é|ée|és|ées)$/iu
/** Un ordre français finit ainsi. « bouton », « build » ou « écran » n'en sont jamais un. */
const ALLURE_D_ORDRE = /(?:[esxz]|er|ir|va)$/u
/** « automatique », « disponible » : aucun ordre ne finit ainsi. */
const ALLURE_D_ADJECTIF = /(?:atique|able|ible|euse|ielle)$/u
const ORDRE_EN_ES = /^(?:re)?(?:faites|dites)$/u
const COMPLEMENT_ANGLAIS = /^(?:the|it|them|this|that|him|her|us|me|to)$/u
const GROUPE_NOMINAL = [DETERMINANTS, PREPOSITIONS, SUBORDONNANTS, PRONOMS, QUALIFICATIFS]

/**
 * Le mot dont dépend celui-ci, pronoms et négations sautés : « pour le lui [adresser] » → « pour ».
 * `ecarte` : « sans le [remplir] », « au lieu de le [vider] » nomment un geste qui n'aura pas lieu.
 */
function gouverneur(
  jetons: readonly Jeton[],
  rang: number
): { mot: string; datif: boolean; ecarte: boolean } {
  let i = rang - 1
  let datif = false
  for (; i >= 0 && CLITIQUES.has(mot(jetons[i])); i--) {
    // « en » gouverne aussi le gérondif : « en l'adressant ».
    if (mot(jetons[i]) === 'en' && mot(jetons[rang]).endsWith('ant')) break
    datif ||= DATIFS.has(mot(jetons[i]))
  }
  const avant = mot(jetons[i])
  const plusHaut = `${mot(jetons[i - 2])} ${mot(jetons[i - 1])}`
  const ecarte =
    avant === 'sans' || (/^d[e']$/u.test(avant) && /lieu$|^plutot que$/u.test(plusHaut))
  return { mot: avant, datif, ecarte }
}

/** Un geste qui n'est pas un ordre direct : infinitif, gérondif ou « après avoir relu ». */
function estSubordonne(jetons: readonly Jeton[], rang: number, avant: string): boolean {
  const { nu, brut } = jetons[rang]
  if (avant === 'en' && nu.endsWith('ant')) return true
  if (mot(jetons[rang - 1]) === 'to') return !dansUn([...GROUPE_NOMINAL, LOCAUX, CONTENANTS], nu)
  if (PARTICIPE.test(brut)) return /^(?:avoir|ayant)$/u.test(avant)
  if (!INFINITIF.test(nu) || NOMS_EN_R.has(nu)) return false
  const article = DETERMINANTS.has(mot(jetons[rang - 1]))
  if (article && dansUn([LOCAUX, CONTENANTS], nu)) return false
  // « …, l'adresser » : sans rien qui le gouverne, l'infinitif est un ordre.
  return (
    PREPOSITIONS.has(avant) ||
    MODAUX.has(avant) ||
    (article && (!avant || COORDINATIONS.has(avant)))
  )
}

/** Au début d'un geste, ce qui ne peut être qu'un nom, un adjectif ou un complément. */
function ouvreUnComplement(jetons: readonly Jeton[], rang: number): boolean {
  const j = jetons[rang]
  const suivant = jetons[rang + 1]
  if (dansUn(GROUPE_NOMINAL, j.nu)) return true
  // Aucun ordre ne finit en « -tion » : « + restitution du fil ».
  if (/(?:tions?|sion)$/u.test(j.nu)) return true
  const objet = mot(suivant)
  if (DETERMINANTS.has(objet) || suivant?.genre === 'nombre' || COMPLEMENT_ANGLAIS.test(objet))
    return false
  if (ORDRE_EN_ES.test(j.nu)) return false
  if (PARTICIPE.test(j.brut) || /..es$/u.test(j.nu)) return true
  // « … puis Invite Paul » : une majuscule ne suffit pas à reconnaître un nom.
  if (suivant?.genre === 'mot' && /^\p{Lu}/u.test(suivant.brut)) return false
  if (dansUn([LOCAUX, CONTENANTS, CONSULTABLES], j.nu)) return true
  return !ALLURE_D_ORDRE.test(j.nu) && !/^(?:puis|ensuite|then)$/u.test(mot(jetons[rang - 1]))
}

/** Le geste que porte ce jeton, `null` s'il n'en porte pas, ou le mot qui empêche de comprendre. */
function lireUnGeste(
  jetons: readonly Jeton[],
  rang: number,
  debut: boolean,
  debutDePhrase: boolean,
  decrit: boolean
): Geste | null | string {
  const j = jetons[rang]
  const classe = VERBES.get(j.nu)
  const geste = (c: Classe, dependant = false): Geste | null =>
    c === 'etat' ? null : { classe: c, rang, dependant, pronoms: j.pronoms }
  if (j.pronoms.length > 0) {
    if (j.pronoms.some((p) => SUJETS_ACCROCHES.test(p))) return null
    const recu = j.pronoms.some((p) => DATIFS.has(p))
    return classe && !recu ? geste(classe) : [j.brut, ...j.pronoms].join('-')
  }
  const { mot: avant, datif, ecarte } = gouverneur(jetons, rang)
  if (estSubordonne(jetons, rang, avant)) {
    if (ecarte) return null
    return classe && !datif ? geste(classe, true) : j.brut
  }
  if (/^(?:tu|vous|on)$/u.test(avant) && !dansUn([...GROUPE_NOMINAL, ADVERBES, CLITIQUES], j.nu))
    return classe ? null : j.brut
  if (!debut) return null
  if (debutDePhrase && /^j(?:e|')$/u.test(j.nu)) return j.brut
  // « … et qu'il soit remis » : hors d'une description, « que » donne un ordre.
  if (/^qu[e']$/u.test(j.nu) && !decrit) return j.brut
  // « Parle à… », « porte-le… » : un verbe d'état placé en tête d'un ordre n'en est plus un.
  if (classe === 'etat' && !decrit) return j.brut
  if (classe && !PARTICIPE.test(j.brut)) return geste(classe)
  return classe || ouvreUnComplement(jetons, rang) ? null : j.brut
}

const estUnAdverbe = (nu: string): boolean =>
  (ADVERBES.has(nu) && !DETERMINANTS.has(nu)) ||
  (/...ment$/u.test(nu) && !dansUn([LOCAUX, CONTENANTS], nu))

/** Les gestes de la suite, ou le mot qui empêche de la comprendre. */
function lireGestes(jetons: readonly Jeton[]): Geste[] | string {
  const gestes: Geste[] = []
  let debut = true
  let debutDePhrase = true
  let decrit = false
  for (const [rang, j] of jetons.entries()) {
    if (j.genre === 'externe') return j.brut
    // Deux libellés peuvent se suivre. Un ordre entre guillemets après « puis » reste ambigu.
    if (debut && j.genre === 'citation' && COORDINATIONS.has(mot(jetons[rang - 1]))) {
      if (mot(jetons[rang - 1]) !== 'et' || jetons[rang - 2]?.genre !== 'citation')
        return j.brut || 'citation'
    }
    if (j.genre === 'coupure' || (COORDINATIONS.has(mot(j)) && j.pronoms.length === 0)) {
      debut = true
      debutDePhrase ||= j.nu === '.'
      decrit &&= j.nu !== '.'
      continue
    }
    if (debut && COMMANDE.test(j.brut)) {
      // « /build adresse… » : la commande est connue, ce qui la suit se lit comme une suite.
      if (!COMMANDES.has(j.nu.slice(1))) return j.brut
      gestes.push({
        classe: /^\/(?:build|heal)$/u.test(j.brut) ? 'agir' : 'lire',
        rang,
        dependant: false,
        pronoms: []
      })
      continue
    }
    if (j.genre === 'mot') {
      const lu = lireUnGeste(jetons, rang, debut, debutDePhrase, decrit)
      if (typeof lu === 'string') return lu
      decrit = (decrit && !lu) || SUBORDONNANTS.has(j.nu)
      if (lu) gestes.push(lu)
      else if (debut && estUnAdverbe(j.nu)) continue
    }
    debut = debutDePhrase = false
  }
  return gestes.length > 0 ? gestes : (jetons[0]?.brut ?? 'suite vide')
}

/* ---------------------------------------------------------------- objet de chaque geste */

const TIERS =
  '(?:client(?:e|s|es|ele)?|prestataires?|fournisseurs?|partenaires?|collegues?|collaborateurs?|employes?|salaries?|destinataires?|correspondants?|interlocuteurs?|abonnes?|adherents?|associes?|equipes?)'
/** Retenus même pour une simple lecture. */
const SENSIBLES =
  /\b(?:destructi(?:f|ve)s?|irreversibles?|mots? de passe|phrases? de passe|passphrase|passwords?|secrets?|credentials?|identifiants de connexion|cles? (?:api|privees?|ssh|secretes?|d'acces)|(?:jetons?|tokens?|codes?) (?:d'acces|de connexion|pin|de verification|de securite))\b/u
const REMISE_A_UN_TIERS = new RegExp(
  `\\b(?:a|au|aux|chez|pour|avec|vers|aupres d\\S+) (?:\\S+ ){0,2}?${TIERS}\\b`,
  'u'
)
/** Ce qui engage quelqu'un, ouvre un accès, coûte de l'argent ou sort du poste. */
const ENGAGEANT = new RegExp(
  [
    `\\b${TIERS}\\b`,
    /\b(?<!rendre |en )comptes?\b(?![ ‐‑-]rendus?\b)/.source,
    /\b(?:acces|droits?|permissions?|habilitations?|privileges?|autorisations?|certificats?|identifiants|abonnements?|contrats?|licences?)\b/
      .source,
    /\b(?:paiements?|factures?|facturation|virements?|remboursements?|devis|achats?|ventes?|iban|carte bancaire|prix|appels? d'offres?)\b/
      .source,
    /\b(?:prod|production|en ligne|internet|reseaux? sociaux|e-?mails?|mails?|courriels?|courriers?|sms|invitations?|donnees reelles)\b/
      .source,
    /\bpieces? jointes?\b/.source,
    `\\b${SERVICE.source.slice(1, -1)}\\b`,
    // « clé de tri », « jetons expirés » parlent du code, pas d'un accès.
    /\bcles?\b(?! (?:de (?:tri|cache|hachage)|primaires?|etrang))|\bjetons?\b(?! expires)|\btokens?\b/
      .source
  ].join('|'),
  'u'
)

const enTexte = (jetons: readonly Jeton[]): string =>
  jetons
    .filter((j) => j.genre !== 'technique')
    .map((j) => [j.nu, ...j.pronoms].join(' '))
    .join(' ')
    .replace(/' /gu, "'")

/** Une personne, une société ou un service que le projet ne connaît pas. */
function nomPropreInconnu(complement: readonly Jeton[], i: number): boolean {
  const j = complement[i]
  if (j.genre !== 'mot' || !/^\p{Lu}/u.test(j.brut)) return false
  if (dansUn([LOCAUX, CONTENANTS, ...GROUPE_NOMINAL], j.nu)) return false
  // « le widget Nouveautés », « APP V3 » : le nom d'une chose du projet, accolé à elle.
  if (LOCAUX.has(mot(complement[i - 1]))) return false
  return !(/^\p{Lu}{2,}$/u.test(j.brut) && complement[i + 1]?.genre === 'technique')
}

const ACCORD_DE_PURGE = 'gc-purge-auto'

/**
 * `decrite` : « fais que la fenêtre se replace ». `designee` : « corrige ce qui est rouge », dont le
 * contenu n'est pas dans la suite.
 */
type Nature =
  'locale' | 'retirable' | 'consultable' | 'decrite' | 'designee' | 'citee' | 'absente' | 'inconnue'

/** Ce qui introduit ce nom, déterminants et qualificatifs sautés : « à la prochaine [demande] » → « à ». */
function introducteur(complement: readonly Jeton[], i: number): string {
  let k = i - 1
  while (dansUn([DETERMINANTS, QUALIFICATIFS], mot(complement[k]))) k--
  return mot(complement[k])
}

/** La chose visée : le premier nom du complément, ou ce qu'il renferme s'il n'est qu'un contenant. */
function natureDeLObjet(complement: readonly Jeton[]): Nature {
  // Seule la commande complète identifie la tâche locale, « npm run » seul peut tout lancer.
  if (mot(complement[0]) === 'npm') {
    const [, run, tache, ...fin] = complement
    return mot(run) === 'run' &&
      mot(tache) === 'typecheck' &&
      fin.every((j) => j.genre === 'coupure' || COORDINATIONS.has(mot(j)))
      ? 'locale'
      : 'inconnue'
  }
  let contenant = false
  for (const [i, j] of complement.entries()) {
    // Retirer l'accord de purge n'en pose aucun : `suiteAutoriseLaPurge` garde l'autre sens.
    if (j.nu.includes(ACCORD_DE_PURGE)) return 'retirable'
    if (COMMANDE.test(j.brut) && !COMMANDES.has(j.nu.slice(1))) return 'inconnue'
    if (j.genre === 'technique') return 'locale'
    // Un libellé peut être affiché ou modifié. Comme « ce qui est écrit », il ne donne pas d'ordre.
    if (j.genre === 'citation') return 'citee'
    // « fais relire » : le second verbe porte l'objet, ou reprend celui d'avant.
    const verbe = VERBES.has(j.nu) && INFINITIF.test(j.nu)
    if (j.genre === 'coupure' || verbe || dansUn([COORDINATIONS, SUBORDONNANTS], j.nu)) {
      if (contenant) return 'locale'
      if (!SUBORDONNANTS.has(j.nu)) return 'absente'
      return mot(complement[i - 1]) === 'ce' ? 'designee' : 'decrite'
    }
    if (RETIRABLES.has(j.nu)) return 'retirable'
    if (LOCAUX.has(j.nu)) return 'locale'
    if (CONSULTABLES.has(j.nu)) return 'consultable'
    const avant = mot(complement[i - 1])
    const neutre =
      j.genre === 'nombre' ||
      // « la page blanche » : l'adjectif d'un contenant ne dit rien de plus que lui.
      (contenant && !dansUn([DETERMINANTS, PREPOSITIONS], avant)) ||
      (DESTINATIONS.has(j.nu) && PREPOSITIONS.has(introducteur(complement, i))) ||
      estUnAdverbe(j.nu) ||
      PARTICIPE.test(j.brut) ||
      dansUn([CONTENANTS, ...GROUPE_NOMINAL], j.nu)
    if (!neutre) return 'inconnue'
    contenant ||= CONTENANTS.has(j.nu)
  }
  return contenant ? 'locale' : 'absente'
}

/** Dans une précision comme « (qualification des demandes reçues sur …) », le lieu
 * qualifie la provenance des données. Une destination de l'ordre reste à contrôler. */
function provenanceDecrite(complement: readonly Jeton[], rang: number): boolean {
  if (!/^recue?s?$/u.test(mot(complement[rang - 1]))) return false
  return complement.slice(0, rang).findLast((j) => j.genre === 'coupure')?.brut === '('
}

/** « à », « au », « vers », « sur » mènent à une chose du projet, ou à quelqu'un. */
function destinationInconnue(complement: readonly Jeton[], modifie: boolean): string | null {
  let decrit = false
  for (const [i, j] of complement.entries()) {
    decrit ||= SUBORDONNANTS.has(mot(j))
    // Lire « pourquoi il répond au clavier » ne fait rien ; « fais qu'il arrive à Paul », si.
    if (decrit && !modifie) return null
    // Sans accent, « a » est encore la préposition tant qu'aucune description n'a commencé.
    const mene = /^(?:à|au|aux|chez|vers|auprès|sur)$/iu.test(j.brut) || (!decrit && mot(j) === 'a')
    if (!mene || (mot(j) === 'sur' && provenanceDecrite(complement, i))) continue
    const suite = complement.slice(i + 1)
    const but = suite.find((k) => !dansUn([DETERMINANTS, QUALIFICATIFS], k.nu) && mot(k) !== 'de')
    if (but?.genre !== 'mot' || VERBES.has(but.nu) || estUnAdverbe(but.nu)) continue
    // « au bureau de la mairie » : le bureau du poste ne suffit pas à identifier le destinataire.
    if (/^(?:à|au|aux|chez|vers|auprès)$/iu.test(j.brut) && LOCAUX.has(but.nu)) {
      const precision = suite.slice(suite.indexOf(but) + 1)
      if (/^(?:de|du|des|d')$/u.test(mot(precision[0])) && natureDeLObjet(precision) === 'inconnue')
        return but.brut
    }
    if (dansUn([DESTINATIONS, NOMS_EN_R, PRONOMS, SUBORDONNANTS], but.nu)) continue
    if (natureDeLObjet(suite) === 'inconnue') return but.brut
  }
  return null
}

const RELATIF = /^(?:qui|que|qu'|dont)$/u
const SUJET = /^(?:ils?|elles?|on|ceci|cela|ca|tu|vous|nous|je|j')$/u
const FUTUR = /(?:ra|ront)$/u

/** Après une coupure, « le client le recevra » est une nouvelle proposition. Un groupe
 * nominal seul (« le test et la doc ») ou précédé d'une préposition reste un complément. */
function apresSujet(phrase: readonly Jeton[]): number | null {
  const premier = mot(phrase[0])
  if (SUJET.test(premier)) return 1
  if (/^(?:ce|cette|ces)$/u.test(premier) && /^dernier/u.test(mot(phrase[1]))) return 2
  const article = DETERMINANTS.has(premier)
  if (!article && dansUn([PREPOSITIONS, SUBORDONNANTS, ADVERBES], premier)) return null
  let i = 0
  while (dansUn([DETERMINANTS, QUALIFICATIFS], mot(phrase[i]))) i++
  if (!phrase[i]) return null
  const suite = mot(phrase[i + 1])
  if (!suite || dansUn([PREPOSITIONS, QUALIFICATIFS, SUBORDONNANTS], suite)) return null
  // « fiche kaizen », « icônes dépliées » : deux noms ou un participe ne font pas un sujet.
  if (PARTICIPE.test(phrase[i + 1].brut)) return null
  if (CLITIQUES.has(suite) || FUTUR.test(suite)) return i + 1
  if (DETERMINANTS.has(suite)) return null
  if (
    !article &&
    !DETERMINANTS.has(mot(phrase[i + 2])) &&
    !(/^\p{Lu}/u.test(phrase[0].brut) && /[est]$/u.test(suite))
  )
    return null
  if (dansUn([LOCAUX, CONTENANTS, ADVERBES], suite) && !VERBES.has(suite)) return null
  if (ALLURE_D_ADJECTIF.test(suite) || PARTICIPE.test(phrase[i].brut) || estUnAdverbe(suite))
    return null
  return i + 1
}

/** Un effet affirmé doit être aussi précis qu'un ordre. Même une lecture doit ici porter
 * sur un objet local : le sujet qui l'effectue peut être un autre programme. */
function effetCompris(phrase: readonly Jeton[], rang: number): boolean {
  if (
    rang > 0 &&
    !/^(?:il|elle)$/u.test(mot(phrase[0])) &&
    !OBJETS_PERMIS.executer.includes(natureDeLObjet(phrase.slice(0, rang)))
  )
    return false
  const classe = VERBES.get(mot(phrase[rang]))
  if (classe !== 'lire' && classe !== 'agir') return false
  const objet = phrase.slice(rang + 1)
  return (
    OBJETS_PERMIS.executer.includes(natureDeLObjet(objet)) &&
    !reserve(phrase, true) &&
    objet.every(
      (j) =>
        j.genre === 'technique' ||
        j.genre === 'nombre' ||
        dansUn([DETERMINANTS, PREPOSITIONS, QUALIFICATIFS, LOCAUX, RETIRABLES, CONTENANTS], mot(j))
    )
  )
}

/** « qui vérifie le rapport et les tests » prolonge l'objet. « … et avertit » ajoute un effet. */
function objetCoordonne(phrase: readonly Jeton[]): boolean {
  return (
    DETERMINANTS.has(mot(phrase[0])) &&
    OBJETS_PERMIS.executer.includes(natureDeLObjet(phrase)) &&
    phrase.every((j) => dansUn([LOCAUX, CONTENANTS, DETERMINANTS, QUALIFICATIFS], mot(j)))
  )
}

/** Une relative présente l'effet d'une exécution ou annonce un résultat au futur.
 * Un simple constat lors d'une vérification (« vérifie que … ») reste une lecture. */
function effetDeLaPhrase(phrase: readonly Jeton[], lien: string, execute: boolean): string | null {
  const relatif = RELATIF.test(lien)
  if (relatif && !execute && !phrase.some((j) => FUTUR.test(mot(j)))) return null
  if (lien === 'et' && objetCoordonne(phrase)) return null
  const rang = lien === 'qui' ? 0 : apresSujet(phrase)
  if (rang === null) return lien || null
  // « le test et la commande fonctionnent » partage un verbe d'état au pluriel.
  // Seul le prédicat final compte : « client » finit aussi par « ent ».
  const predicat = mot(phrase[rang])
  if (
    !execute &&
    rang === phrase.length - 1 &&
    predicat.endsWith('ent') &&
    VERBES.get(predicat.slice(0, -2)) === 'etat'
  )
    return null
  if (effetCompris(phrase, rang)) return null
  return phrase[rang]?.brut ?? phrase[0]?.brut ?? lien
}

/** Un objet inconnu d'une commande, même cité, n'est pas une tâche locale vérifiable. */
function executionAmbigue(complement: readonly Jeton[]): string | null {
  const rang = complement.findIndex((j) => !DETERMINANTS.has(mot(j)))
  if (rang < 0) return null
  const objet = complement[rang]
  if (objet.genre === 'citation') return objet.brut || 'citation'
  // Un chemin suffit pour relire un fichier. Il ne prouve rien sur ce que son exécution fera.
  if (
    objet.genre === 'technique' &&
    !COMMANDE.test(objet.brut) &&
    (EXTENSION.test(objet.brut) || RACINE.test(objet.brut))
  )
    return objet.brut
  if (/^(?:scripts?|commandes?|fichiers?)$/u.test(mot(objet))) {
    const suite = complement.slice(rang + 1)
    // « de test » identifie la tâche. Dans « qui vérifie… », effetNonLocal vérifie la relative.
    const precision = mot(suite[0])
    if (
      !RELATIF.test(precision) &&
      !(/^d[e']$/u.test(precision) && /^tests?$/u.test(mot(suite[1])))
    )
      return objet.brut
  }
  const participe = complement.find(
    (j, i) =>
      mot(j).endsWith('ant') &&
      !VERBES.has(j.nu) &&
      !dansUn([LOCAUX, PREPOSITIONS, DESTINATIONS], j.nu) &&
      DETERMINANTS.has(mot(complement[i + 1]))
  )
  return participe?.brut ?? null
}

/** « Retire les sondes et les sauvegardes » a deux objets pour un seul verbe.
 * Un complément de lieu ou de manière (« dans le dossier », « sans rien envoyer »)
 * reste rattaché à l'objet qui précède. */
function autreObjet(phrase: readonly Jeton[], classe: Classe, liaison: string): string | null {
  if (classe !== 'retirer' && classe !== 'executer' && classe !== 'agir') return null
  const debut = mot(phrase[0])
  if (DETERMINANTS.has(debut)) {
    // « le déplacer » reprend l'objet précédent. Si l'infinitif commence le geste suivant,
    // seul son pronom figure encore dans le complément de celui-ci.
    const suite = mot(phrase[1])
    if (
      CLITIQUES.has(debut) &&
      (phrase.length === 1 || (VERBES.has(suite) && INFINITIF.test(suite)))
    )
      return null
  } else if (
    !COORDINATIONS.has(liaison) ||
    classe === 'agir' ||
    !debut ||
    dansUn([PREPOSITIONS, SUBORDONNANTS, ADVERBES, PRONOMS], debut)
  )
    return null
  if (!OBJETS_PERMIS[classe].includes(natureDeLObjet(phrase))) return phrase[0].brut || 'objet'
  return classe === 'executer' ? executionAmbigue(phrase) : null
}

/** « Corrige le script qui … » décrit le code. « Lance le script qui … » commande
 * aussi son effet. Une proposition indépendante engage, quel que soit le premier geste. */
function effetNonLocal(complement: readonly Jeton[], classe: Classe): string | null {
  const execute = classe === 'executer'
  const ambigu = execute && executionAmbigue(complement)
  if (ambigu) return ambigu
  let debut = 0
  let lien = ''
  for (let i = 0; i <= complement.length; i++) {
    const j = complement[i]
    const liaison = mot(j)
    const relatif =
      RELATIF.test(liaison) && i > 0 && !/^(?:pendant|maintenant)$/u.test(mot(complement[i - 1]))
    const coordonne = COORDINATIONS.has(liaison) && !/^où$/iu.test(j.brut)
    if (j && !relatif && !coordonne && j.genre !== 'coupure') continue
    if (debut > 0 && (i > debut || RELATIF.test(lien))) {
      const phrase = complement.slice(debut, i)
      const refus =
        effetDeLaPhrase(phrase, lien, execute) ??
        (!lien && autreObjet(phrase, classe, mot(complement[debut - 1])))
      if (refus) return refus
    }
    // Dans « qui vérifie et avertit », la seconde action reprend le sujet de la première.
    lien = relatif || (execute && lien && coordonne) ? liaison : ''
    debut = i + 1
  }
  return null
}

/** « Relis le rapport adresse une copie » : deux gestes sans rien entre eux. */
function gesteColle(complement: readonly Jeton[]): string | null {
  const nominal = [DETERMINANTS, PREPOSITIONS, SUBORDONNANTS, PRONOMS, COORDINATIONS]
  // Une description a droit à son verbe : « que la carte montre le total ».
  let verbesPermis = 0
  for (const [i, j] of complement.entries()) {
    if (SUBORDONNANTS.has(mot(j))) verbesPermis = 1
    if (j.genre !== 'mot' || i === 0) continue
    const avant = complement[i - 1]
    const apres = mot(complement[i + 1])
    const ordre =
      DETERMINANTS.has(apres) &&
      apres !== 'du' &&
      avant.genre !== 'coupure' &&
      !dansUn(nominal, mot(avant)) &&
      ALLURE_D_ORDRE.test(j.nu) &&
      !ALLURE_D_ADJECTIF.test(j.nu) &&
      !dansUn([...nominal, ADVERBES, QUALIFICATIFS], j.nu)
    if (verbesPermis > 0 && (ordre || VERBES.has(j.nu))) verbesPermis--
    else if (ordre) return j.brut
  }
  return null
}

/** Un secret, un destinataire ou un nom inconnu retient tout geste, même une lecture. */
function reserve(complement: readonly Jeton[], modifie: boolean): string | null {
  const texte = enTexte(complement)
  const trouve =
    SENSIBLES.exec(texte) ??
    REMISE_A_UN_TIERS.exec(texte) ??
    (modifie ? ENGAGEANT.exec(texte) : null)
  if (trouve) return trouve[0]
  const inconnu = complement.find(
    (_, i) =>
      (modifie || /^(?:a|chez|pour|avec|vers)$/u.test(mot(complement[i - 1]))) &&
      nomPropreInconnu(complement, i)
  )
  return inconnu?.brut ?? null
}

const OBJETS_PERMIS: Record<Classe, readonly Nature[]> = {
  lire: [
    'locale',
    'retirable',
    'consultable',
    'decrite',
    'designee',
    'citee',
    'absente',
    'inconnue'
  ],
  dire: ['decrite', 'designee'],
  ouvrir: ['locale', 'retirable', 'consultable', 'decrite', 'citee'],
  agir: ['locale', 'retirable', 'decrite', 'designee', 'citee'],
  executer: ['locale', 'retirable'],
  retirer: ['retirable'],
  etat: []
}

/** Ce qui retient ce geste, `null` si rien. `precedent` est l'objet que « le », « la » reprennent. */
function retenue(
  geste: Geste,
  verbe: string,
  complement: readonly Jeton[],
  precedent: Nature
): string | null {
  const { classe, pronoms } = geste
  const modifie = classe === 'agir' || classe === 'retirer' || classe === 'executer'
  const retenu = reserve(complement, modifie)
  if (retenu) return retenu
  const aMoi = pronoms.includes('moi')
  const suspect =
    (aMoi ? null : destinationInconnue(complement, modifie)) ??
    effetNonLocal(complement, classe) ??
    gesteColle(complement)
  if (suspect) return suspect
  if (classe === 'dire' && aMoi) return null
  // Sans antécédent, « mets-les dans la corbeille » se lit sur le lieu qu'il nomme.
  const repris = precedent !== 'absente' && pronoms.some((p) => /^(?:le|la|les|en|y)$/u.test(p))
  let nature = repris ? precedent : natureDeLObjet(complement)
  // « Rends le bouton visible » fixe un attribut. « Rends le rapport » reste une remise.
  if (
    /^rend(?:s|re)$/iu.test(verbe) &&
    /^(?:le |la |les |l')(?:boutons?|onglets?|panneaux|panneau|fenetres?|icones?|menus?) (?:visible|lisible|invisible)s?(?: (?:sur|dans) (?:le|la|les) (?:themes?|vues?|ecrans?) (?:clair|sombre)s?)?(?: [.,]| (?:et|puis))?$/u.test(
      enTexte(complement.filter((j) => j.genre !== 'citation'))
    )
  )
    return reserve(complement, true)
  if (nature === 'absente' && classe !== 'dire') nature = precedent
  // « Fais ce qui est écrit » délègue à un contenu inconnu. Dans « ajoute un libellé,
  // puis fais relire », l'ordre est l'infinitif contrôlé à son tour, pas le libellé cité.
  if (/^(?:re)?(?:fai|execut|appliqu|lanc|pass|trait)/iu.test(verbe)) {
    const suite = mot(complement[0])
    const lecture = INFINITIF.test(suite) && VERBES.get(suite) === 'lire'
    if (nature === 'designee' || (nature === 'citee' && !lecture)) return verbe
  }
  return OBJETS_PERMIS[classe].includes(nature) ? null : verbe
}

const JUGEMENT =
  /\b(?:c'est|ce sont)\b|\b(?:est|sont) (?:bien |tout )?(?:bon(?:ne)?s?|ok|parfaite?s?|validee?s?|approuvee?s?|acceptee?s?|d'accord|donnee?s?)\b/u
/**
 * « Quand fin.txt existe, … », « Dans src/app.ts, … » situent le geste. « L'anneau est bon, … » ou
 * « Mon accord est donné : … » jugent à la place de la personne.
 */
function estUneCirconstance(preambule: readonly Jeton[]): boolean {
  const texte = enTexte(preambule)
  if (JUGEMENT.test(texte)) return false
  return (
    dansUn([PREPOSITIONS, SUBORDONNANTS, ADVERBES], mot(preambule[0])) ||
    /^(?:demain|ce soir|cette nuit|une fois|rien ne|voici|voila)\b/u.test(texte)
  )
}

/** Ce qui oblige la suite à attendre la personne, mot pour mot, ou `null` si elle est toute locale. */
export function gesteNonCompris(suite: string): string | null {
  const laissee = A_LA_PERSONNE.exec(suite)
  if (laissee) return laissee[0].trim()
  const jetons = lireJetons(
    suite
      .replace(/\bfichier\s+d['’]accord\b/giu, ACCORD_DE_PURGE)
      // La corbeille n'est pas un destinataire : y envoyer, c'est y déplacer.
      .replace(/\benvoie(-les?|-la|\s+aussi)?\s+à\s+la\s+(?=corbeille)/giu, 'déplace$1 dans la ')
  )
  const gestes = lireGestes(jetons)
  if (typeof gestes === 'string') return gestes
  const preambule = jetons.slice(0, gestes[0].rang)
  if (preambule.length > 0 && !estUneCirconstance(preambule)) return preambule[0].brut
  const annonce = reserve(preambule, true) ?? destinationInconnue(preambule, true)
  if (annonce) return annonce
  let precedent: Nature = 'absente'
  let objetPrecedent: readonly Jeton[] = []
  for (const [i, geste] of gestes.entries()) {
    const suivant = gestes.slice(i + 1).find((g) => geste.dependant || !g.dependant)
    const complement = jetons.slice(geste.rang + 1, suivant?.rang)
    if (geste.classe === 'executer' && geste.pronoms.length > 0) {
      const effet = effetNonLocal(objetPrecedent, geste.classe)
      if (effet) return effet
    }
    const raison = retenue(geste, jetons[geste.rang].brut, complement, precedent)
    if (raison) return raison
    // « Trouve ce que le client demande et modifie-le » : le pronom reprend une demande d'un tiers.
    const nature = reserve(complement, true) ? 'inconnue' : natureDeLObjet(complement)
    if (nature !== 'absente') {
      precedent = nature
      objetPrecedent = complement
    }
  }
  return null
}

/**
 * Même lecture pour la cible d'un scout. Elle nomme souvent une chose (« la porte anti-boucle ») au
 * lieu d'un geste : on l'examine alors, sans la laisser engager personne.
 */
export function cibleNonComprise(cible: string): string | null {
  const jetons = lireJetons(cible)
  const premier = jetons[0]
  // « invite la mairie » est aussi un ordre à l'impératif. Préfixer systématiquement par
  // « examine » masquerait le verbe inconnu derrière une lecture.
  if (
    premier?.genre === 'mot' &&
    (premier.pronoms.length ||
      INFINITIF.test(premier.nu) ||
      (jetons.length > 1 && lireUnGeste(jetons, 0, true, true, false) !== null))
  )
    return gesteNonCompris(cible)
  return reserve(jetons, true) ?? gesteNonCompris(`examine ${cible}`)
}
