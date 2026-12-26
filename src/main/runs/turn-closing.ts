/**
 * CE QUI RESTE A DIRE, une fois retranche ce qui a DEJA ete dit.
 *
 * C'est la SEULE garde anti-doublon, et elle regarde le CONTENU. L'ancienne se contentait de
 * demander « des deltas ont-ils ete vus ? » et, si oui, jetait le texte final en entier au motif
 * qu'il « reprend ce qui a deja ete dit ». Ce motif n'est vrai que d'un tour qui ne parle qu'une
 * fois. Des qu'un tour parle ENTRE ses appels d'outils -- ce que la consigne « jamais de fil muet »
 * lui demande -- son texte final est du texte NEUF, et il etait perdu.
 *
 * MESURE le 2026-09-11 : quatre phrases diffusees (222 caracteres), puis le process
 * principal relance pendant la redaction. A la reprise le texte final existait ; le veto l'a jete.
 * L'utilisateur a lu « je lance les tests » puis plus rien, sans moyen de savoir si c'etait fini,
 * pour 10652 tokens de sortie deja payes.
 */
export function resteADire(closing: string, dejaDit: string): string {
  const deja = dejaDit.trim()
  if (!deja) return closing
  // Prolongement : le texte final reprend le debut deja diffuse, on ne publie que la suite.
  if (closing.startsWith(deja)) return closing.slice(deja.length).trim()
  // Rien de neuf : tout ce que porte la cloture a deja ete affiche.
  if (deja.includes(closing.trim())) return ''
  /*
   * LE MEME TEXTE, AUX BLANCS PRES. Les deux textes compares ne sont pas assembles par le meme code :
   * le deja-dit recolle les deltas avec leurs separateurs (`collerTexteParle`, `\n\n` entre deux
   * messages), le texte de cloture rebatit les morceaux par `.join('')` une fois les `<cmd>` retires.
   * Une jointure peut donc porter un saut de ligne d'un cote et rien de l'autre. MESURE
   * (2026-10-11) : identiques sans les blancs (34 967 caracteres), differents au caractere 972 a cause
   * d'un seul `\n\n` — et 37 970 caracteres, galerie `html-render` comprise, publies une seconde fois.
   * Le contenu est le critere ; les blancs n'en font pas partie.
   */
  const dejaSansBlancs = sansBlancs(deja)
  const closingSansBlancs = sansBlancs(closing)
  if (dejaSansBlancs.includes(closingSansBlancs)) return ''
  if (closingSansBlancs.startsWith(dejaSansBlancs))
    return closing.slice(apresNonBlancs(closing, dejaSansBlancs.length)).trim()
  // Plusieurs reponses dans le tour : la cloture ne reprend que la derniere, puis y ajoute une ligne.
  const repris = finDejaDite(dejaSansBlancs, closingSansBlancs)
  return repris ? closing.slice(apresNonBlancs(closing, repris)).trim() : closing
}

/** En dessous, une fin et un debut identiques peuvent n'etre qu'un hasard : on ne rogne rien. */
const REPRISE_MIN = 40

/** Longueur de la plus longue fin de `deja` par laquelle `closing` commence, 0 sous le seuil. */
function finDejaDite(deja: string, closing: string): number {
  if (closing.length < REPRISE_MIN) return 0
  const amorce = closing.slice(0, REPRISE_MIN)
  for (let i = deja.indexOf(amorce); i >= 0; i = deja.indexOf(amorce, i + 1))
    if (closing.startsWith(deja.slice(i))) return deja.length - i
  return 0
}

function sansBlancs(texte: string): string {
  return texte.replace(/\s+/gu, '')
}

/** Position dans `texte` juste apres ses `compte` premiers caracteres non blancs. */
function apresNonBlancs(texte: string, compte: number): number {
  let vus = 0
  let position = 0
  while (position < texte.length && vus < compte) {
    if (!/\s/u.test(texte[position])) vus += 1
    position += 1
  }
  return position
}

/** Flux dédié : ce texte de clôture n'appartient à aucun stream déjà ouvert. */
export function closingStreamId(turnId: string): string {
  return `${turnId}:closing`
}

/**
 * UN SEUL ÉVÈNEMENT POUR LE DISQUE ET POUR LE FIL VIVANT — sinon le texte est écrit sans jamais s'afficher.
 *
 * MESURÉ le 2026-08-17 (tour « finis ça une bonne fois pour toutes ») : tout le texte
 * du tour tenait dans UNE part de flux `<turnId>:closing`, celle que la clôture écrit dans le store.
 * L'utilisateur n'a vu que la ligne du gate ; le reste n'est apparu qu'à l'envoi du message SUIVANT,
 * qui provoque une relecture du store. Cause : le renderer ne reçoit que l'événement `done`, et son
 * réducteur le réduit à `{ kind: 'done' }` — le texte du `done` y est jeté, par construction, pour ne
 * pas dupliquer ce qui a déjà été streamé.
 *
 * La décision (dupliquer ou non) vit ICI et une seule fois : le renderer ne peut pas la reproduire, il
 * ne sait pas ce que le tour a déjà streamé. L'appelant (`EvenementsDuPilote`) enregistre et diffuse ce
 * même delta.
 */
export function closingTurnDelivery(
  turnId: string,
  closingText: string | undefined,
  texteDejaStreame?: string
): { kind: 'delta'; streamId: string; text: string } | undefined {
  const closing = closingText?.trim()
  if (!closing) return undefined
  /*
   * ON NE REPUBLIE QUE CE QUI N'A PAS DEJA ETE DIT.
   *
   * Le `done` reprend souvent le texte deja diffuse ; le fil l'affichait alors DEUX FOIS (signale
   * par l'utilisateur le 2026-09-09 sur un rendu de scout). On retranche donc ce qui a deja ete dit
   * et on ne persiste que le RESTE. Rien de neuf a dire => aucune livraison. Cette comparaison de
   * contenu remplace l'ancien veto « des deltas ont ete vus », qui jetait des textes finaux NEUFS.
   */
  const reste = resteADire(closing, texteDejaStreame ?? '')
  if (!reste) return undefined
  return { kind: 'delta', streamId: closingStreamId(turnId), text: reste }
}
