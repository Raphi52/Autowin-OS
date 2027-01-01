/**
 * Rendu markdown LÉGER sans dépendance (sûr : pas de HTML injecté, on ne produit
 * que des éléments React). Gère : blocs ``` ```, `code` inline, **gras**, liens
 * `[texte](http…)` + auto-liens http(s), listes `- `/`* `, tableaux GFM
 * (`| a | b |` + ligne séparatrice, alignement par `:`), et sauts de ligne.
 * Les liens web s'ouvrent en externe. Les fichiers passent par le lecteur de la
 * réponse ou par le contrôle du processus principal.
 */
import { memo, useMemo, useRef, useState } from 'react'
import { Glyphe, IconeGeste } from '../apparence/icones'
import { MAX_INLINE_HTML_CHARS, prepareChatHtml } from './chat-html-inline'
import { useAjusterALaLargeur } from './ajuster-a-la-largeur'
import { retirerLignePromptSuivant } from '../../../shared/prompt-suivant'
import { parseFileRef } from '../../../shared/file-ref'
import { tokenizeMarkdownCodeBlocks } from './markdown-blocs'
import { ArtifactDiagramPreview } from './ArtifactDiagramPreview'
import { Bloc3D } from './Bloc3D'
import { BlocHtmlInteractif } from './BlocHtmlInteractif'
import { BlocPageReact } from './BlocPageReact'
import { BlocDonnees } from './BlocDonnees'
import { PropositionDeFils } from './PropositionDeFils'
import { splitFinalSummary, type FinalSummaryParts } from './markdown-cloture'
import { formaterNombre } from '../langue'
import {
  texteArtefactsEtBandeaux as texte,
  useTextesArtefactsEtBandeaux
} from '../textes-ecrans/artefacts-et-bandeaux'

/**
 * Les aides de rendu ci-dessous ne sont pas des composants : `texte` lit la langue au moment de
 * l'appel. `Markdown` s'abonne à la langue (`useTextesArtefactsEtBandeaux`) pour être redessiné
 * quand elle change, sinon `memo` garderait la bulle dans l'ancienne langue.
 */
type MarkdownProps = {
  text: string
  /** Fence ouverte dans un fragment texte précédent, séparé visuellement par une carte d'action. */
  continuationPrefix?: string
  highlightFinalSummary?: boolean
}

/**
 * MÉMOÏSATION DU RENDU — le fil se re-rend à chaque lot de deltas ; sans `memo`, les bulles déjà
 * figées repayaient un parse CommonMark complet à chaque frame alors que leur texte n'a pas bougé.
 * Les props sont des primitives : la comparaison superficielle de `memo` est ici exacte.
 */
export const Markdown = memo(function Markdown({
  text,
  continuationPrefix,
  highlightFinalSummary = false
}: MarkdownProps): React.JSX.Element {
  useTextesArtefactsEtBandeaux()
  /*
   * La ligne technique du prompt suivant ne s AFFICHE jamais : elle ne sert qu a pre-garnir en grise
   * le champ de saisie. La retirer ici, au plus pres du rendu, evite de la filtrer dans chaque
   * appelant -- et de la laisser clignoter caractere par caractere pendant le streaming.
   */
  const brut = continuationPrefix ? `${continuationPrefix}\n${text}` : text
  const source = retirerLignePromptSuivant(brut)
  return (
    <div className="md">
      {highlightFinalSummary ? renderAvecClotures(source) : renderMarkdownBlocks(source, 'body')}
    </div>
  )
})

/**
 * TOUS les blocs de cloture d'un texte sont encadres, pas seulement le dernier (2026-10-10).
 * Signale par l'utilisateur : un tour qui recoit une consigne en cours de route ecrit DEUX blocs
 * dans le meme texte, et seul le second etait entoure. `splitFinalSummary` isole le DERNIER bloc
 * complet ; on recommence donc sur ce qui le precede.
 *
 * LES CLES SE COMPTENT DEPUIS LE DEBUT DU TEXTE (2026-10-31) : numerotees depuis la fin,
 * elles changeaient pour tout ce qui precede des qu'une cloture arrivait, donc React jetait les blocs
 * vivants. Le carrousel de /draft, pose par `montrer_bloc` avant le texte final, redevenait une bande
 * vide de 48 px au-dessus de la zone visible, et ne revenait qu'a un defilement ou au message suivant.
 * Un texte ne fait que grandir par la fin : compter depuis le debut garde chaque bloc a sa place.
 */
function renderAvecClotures(source: string): React.ReactNode[] {
  const decoupes: FinalSummaryParts[] = []
  let corps = source
  for (let partie = splitFinalSummary(corps); partie; partie = splitFinalSummary(corps)) {
    decoupes.unshift(partie)
    corps = partie.before
  }
  return [
    ...(corps || decoupes.length === 0 ? renderMarkdownBlocks(corps, 'body') : []),
    ...decoupes.flatMap(({ summary, after }, rang) => [
      <section
        key={`final-summary-${rang}`}
        className="md-final-summary"
        aria-label={texte('markdown.resumeFinal')}
      >
        {renderMarkdownBlocks(summary, `summary-${rang}`)}
      </section>,
      ...(after ? renderMarkdownBlocks(after, `after-${rang}`) : [])
    ])
  ]
}

function renderMarkdownBlocks(text: string, keyPrefix: string): React.ReactNode[] {
  // Plus de scene ```threejs montee dans le carrousel /draft qui la suit : un carrousel
  // en volume est desormais UNE page ```html-interactif qui porte sa scene (
  // scripts/draft-carrousel.mjs). Chaque bloc se rend seul.
  return tokenizeMarkdownCodeBlocks(text).map((block, index) => {
    if (block.kind === 'html-render' && block.content.length > MAX_INLINE_HTML_CHARS)
      return (
        // Trop volumineux pour etre injecte dans le fil. On le dit explicitement plutot que de le
        // laisser passer pour un bloc de code ordinaire : le modele a demande un RENDU, et savoir
        // qu'il a ete refuse — et pourquoi — vaut mieux qu'un silence.
        <details
          key={`${keyPrefix}-html-too-large-${index}`}
          className="md-html-oversize"
          data-testid="chat-inline-html-too-large"
        >
          <summary>
            {texte('markdown.htmlIgnore', {
              taille: formaterNombre(block.content.length),
              limite: formaterNombre(MAX_INLINE_HTML_CHARS)
            })}
          </summary>
          <pre className="md-code">
            <code>{block.content}</code>
          </pre>
        </details>
      )

    if (block.kind === 'html-render') {
      const prepared = prepareChatHtml(block.content)
      return (
        // Rendu DANS le fil, pas dans une vignette. L'iframe precedente imposait une bordure, une
        // barre d'outils et une hauteur fixe qui scrollait : le contenu etait enferme dans une boite
        // au lieu d'embellir la reponse. Le prix de ce choix est que le HTML du modele vit desormais
        // dans le DOM de l'app — c'est `sanitizeChatHtml` qui porte seul cette frontiere.
        <BlocHtmlRendu
          key={`${keyPrefix}-html-render-${index}`}
          html={prepared.html}
          scopeId={prepared.scopeId}
        />
      )
    }
    if (block.kind === 'mermaid')
      return (
        // Diagramme Mermaid RENDU dans le fil. Tout le travail delicat (import paresseux,
        // `securityLevel: 'strict'`, etat de chargement, repli sur la source quand la syntaxe est
        // invalide) vit deja dans `ArtifactDiagramPreview` : on le reutilise plutot que de le
        // reecrire, sinon les deux copies divergeraient au premier correctif.
        <div
          key={`${keyPrefix}-mermaid-${index}`}
          className="md-mermaid"
          data-testid="chat-inline-mermaid"
        >
          <ArtifactDiagramPreview source={block.content} />
        </div>
      )

    if (block.kind === 'html-interactif')
      return (
        // Page dont les scripts TOURNENT, dans le cadre isole des scenes 3D.
        <BlocHtmlInteractif key={`${keyPrefix}-html-interactif-${index}`} html={block.content} />
      )
    if (block.kind === 'html-interactif-en-cours')
      return (
        // Fence encore ouverte : rien ne s'execute avant la cloture. Le code reste
        // lisible a la demande, replie.
        <details
          key={`${keyPrefix}-html-interactif-en-cours-${index}`}
          className="bloc-html-interactif-en-cours"
          data-testid="chat-inline-html-interactif-en-cours"
        >
          <summary>
            {texte('pageInteractive.enEcriture', {
              lignes: formaterNombre(block.content.split('\n').length)
            })}
          </summary>
          <pre className="md-code">
            <code>{block.content}</code>
          </pre>
        </details>
      )
    if (block.kind === 'page-react')
      return (
        // Page React écrite par l'agent (interrupteur « page React » du fil), affichée pendant
        // qu'elle s'écrit. Même clé du début à la fin : la page se complète sans se recharger.
        <BlocPageReact
          key={`${keyPrefix}-page-react-${index}`}
          code={block.content}
          fin={block.fin === true}
          suite={block.suite === true}
        />
      )
    if (block.kind === 'scene-3d')
      return (
        // Scene three.js VIVANTE, executee dans un cadre isole sans reseau (Bloc3D.tsx). Le code
        // n'entre jamais dans la page de l'app.
        <Bloc3D key={`${keyPrefix}-scene-3d-${index}`} code={block.content} />
      )

    if (block.kind === 'donnees' && block.donnees)
      return (
        // Bloc de DONNEES : le modele a envoye un JSON, l'app le met en page.
        <BlocDonnees
          key={`${keyPrefix}-donnees-${index}`}
          donnees={block.donnees}
          source={block.content}
        />
      )

    if (block.kind === 'fils' && block.taches)
      return (
        // Proposition « Lancer en N fils » : la carte attend un clic, ChatView lance.
        <PropositionDeFils
          key={`${keyPrefix}-fils-${index}`}
          taches={block.taches}
          source={block.content}
        />
      )

    if (block.kind === 'code')
      return (
        // Bloc de code du fil, avec un bouton de copie en haut a droite.
        //
        // Pourquoi : le texte propose par le modele (requete SQL, message de commit, extrait de
        // code) est fait pour etre REPRIS ailleurs. Le selectionner a la souris dans un bloc qui
        // scrolle est penible et perd souvent la derniere ligne.
        //
        // Pourquoi sans etat React : ce module n'importe que `memo`, et le retour visuel de la
        // copie tient dans un attribut lu par la feuille de style (`.md-code__copie`). Un hook
        // aurait impose un import supplementaire pour un simple accuse de reception.
        <pre key={`${keyPrefix}-code-${index}`} className="md-code">
          <button
            type="button"
            className="md-code__copie"
            data-testid="md-code-copie"
            title={texte('markdown.copier')}
            aria-label={texte('markdown.copier')}
            onClick={(evenement) => {
              void navigator.clipboard?.writeText(block.content)
              const bouton = evenement.currentTarget
              bouton.dataset.copie = 'oui'
              window.setTimeout(() => {
                bouton.dataset.copie = ''
              }, 1500)
            }}
          >
            <IconeGeste nom="copier" />
            <IconeGeste nom="valider" />
          </button>
          <code>{block.content}</code>
        </pre>
      )
    return <span key={`${keyPrefix}-text-${index}`}>{renderTextBlock(block.content)}</span>
  })
}

type Align = 'left' | 'center' | 'right'

/**
 * Une ligne de tableau. Les pipes ENCADRANTS sont facultatifs : `a | b | c` est une forme GFM
 * parfaitement valide, et l'exiger faisait tomber le tableau ENTIER en texte brut — c'est ce qu'on
 * voyait quand un tableau de skill « n'affichait pas tout ». Reproduit par test avant correction.
 */
const TABLE_ROW = /^\s*[^|\n]*\|/
/** Le séparateur, pipes encadrants également facultatifs. */
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/

/**
 * Découpe une ligne `| a | b |` en cellules. Les `\|` échappés restent littéraux, et un pipe DANS du
 * code inline n'est pas un séparateur.
 *
 * Découpage manuel plutôt qu'un `split` : `` `git log | head` `` contient un pipe qui appartient à la
 * commande. Le traiter comme une frontière décalait toutes les colonnes suivantes d'un cran — ce qui
 * se voit comme des colonnes en trop, ou mal alignées. Reproduit par test avant correction.
 */
function splitRow(line: string): string[] {
  const texte = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cellules: string[] = []
  let courante = ''
  let dansCode = false
  for (let i = 0; i < texte.length; i += 1) {
    const c = texte[i]
    if (c === '\\' && texte[i + 1] === '|') {
      courante += '|'
      i += 1
      continue
    }
    if (c === '`') dansCode = !dansCode
    if (c === '|' && !dansCode) {
      cellules.push(courante.trim())
      courante = ''
      continue
    }
    courante += c
  }
  cellules.push(courante.trim())
  return cellules
}

function parseAlignments(separator: string): Align[] {
  return splitRow(separator).map((spec) => {
    const left = spec.startsWith(':')
    const right = spec.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    return 'left'
  })
}

/**
 * Niveau d'une valeur de cellule pour la pastille : score numérique (`88`, `88/100`,
 * `88 %`) sur seuils 70/40, ou statut connu. `null` = pas de pastille.
 */
function badgeLevel(value: string): 'good' | 'warn' | 'bad' | null {
  // Le score arrive presque toujours EMPHASE (`**88**`, `` `88` ``) : les skills graissent la colonne
  // Score par convention. Tester la valeur brute faisait echouer le motif numerique sur les etoiles,
  // donc la pastille ne s'allumait JAMAIS en usage reel — la colonne sortait en texte plat.
  const value_ = value.replace(/^[*`_\s]+|[*`_\s]+$/gu, '')
  const score = /^(\d{1,3})(?:\s*\/\s*100|\s*%)?$/.exec(value_)
  if (score) {
    const n = Number(score[1])
    if (n > 100) return null
    return n >= 70 ? 'good' : n >= 40 ? 'warn' : 'bad'
  }
  const status = value_
    .toUpperCase()
    .replace(/[✅⚠⛔🟢🟠🔴\s.]/gu, '')
    .replace(/\uFE0F/gu, '')
  if (!status) return null
  if (['GREEN', 'VERT', 'OK', 'PASS', 'FAIT', 'DONE'].includes(status)) return 'good'
  if (['WARN', 'ORANGE', 'DEGRADED', 'DEGRADE', 'PARTIEL', 'ENCOURS', 'FLAKY'].includes(status))
    return 'warn'
  if (['RED', 'ROUGE', 'FAIL', 'KO', 'BLOQUE', 'BLOQUÉ', 'INVALID'].includes(status)) return 'bad'
  return null
}

function renderCell(value: string): React.ReactNode {
  const level = badgeLevel(value)
  if (!level) return inline(value)
  // La pastille PORTE deja l'emphase (fond colore, graisse) : garder les `**` du markdown les
  // afficherait litteralement a l'interieur.
  return <span className={`md-badge md-badge-${level}`}>{value.replace(/[*`_]/gu, '').trim()}</span>
}

/** Rend un tableau GFM (entête + séparateur + lignes) en `<table>`. */
function renderTable(rows: string[], keyPrefix: string): React.ReactNode {
  const headers = splitRow(rows[0])
  const aligns = parseAlignments(rows[1])
  const body = rows.slice(2).map(splitRow)
  const alignOf = (i: number): Align => aligns[i] ?? 'left'
  // Le nombre de colonnes est le MAXIMUM observe, pas la largeur de l'entete : itérer sur `headers`
  // faisait disparaitre sans le moindre bruit les cellules d'une ligne plus large que son entete.
  // Perdre une donnee en silence est pire que rendre une colonne sans titre.
  const columnCount = Math.max(headers.length, ...body.map((cells) => cells.length))
  const columns = Array.from({ length: columnCount }, (_, i) => i)
  return (
    <CadreDeTableau key={keyPrefix} contenu={rows.join('\n')}>
      <table className="md-table">
        <thead>
          <tr>
            {columns.map((i) => (
              <th key={`th-${i}`} style={{ textAlign: alignOf(i) }}>
                {inline(headers[i] ?? '')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((cells, r) => (
            <tr key={`tr-${r}`}>
              {columns.map((i) => (
                <td key={`td-${r}-${i}`} style={{ textAlign: alignOf(i) }}>
                  {renderCell(cells[i] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </CadreDeTableau>
  )
}

/**
 * Bloc ```html-render``` du fil. Il ne defile jamais en largeur : ce que la feuille de style n'a pas
 * pu rendre fluide est reduit a l'echelle de la colonne (voir `ajuster-a-la-largeur.ts`).
 */
function BlocHtmlRendu({ html, scopeId }: { html: string; scopeId: string }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // fix-ok: React 19 compare `dangerouslySetInnerHTML` par IDENTITE d'objet (react-dom-client,
  // updateProperties : `propKey !== lastProp` -> `innerHTML = __html`). Un `{ __html }` neuf a chaque
  // rendu reecrivait tout le bloc : un carrousel perdait la proposition cochee.
  // Meme objet tant que le HTML ne change pas.
  const contenu = useMemo(() => ({ __html: html }), [html])
  useAjusterALaLargeur(ref, html)
  return (
    <div
      ref={ref}
      className="md-html"
      data-testid="chat-inline-html"
      data-html-scope={scopeId}
      dangerouslySetInnerHTML={contenu}
    />
  )
}

/** Cadre d'un tableau GFM : meme regle, un tableau trop large est reduit, jamais mis a defiler. */
function CadreDeTableau({
  contenu,
  children
}: {
  contenu: string
  children: React.ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useAjusterALaLargeur(ref, contenu)
  return (
    <div ref={ref} className="md-table-wrap">
      {children}
    </div>
  )
}

/** Rend un bloc de texte en groupant les listes `- `/`* ` en `<ul>` et les tableaux GFM. */
function renderTextBlock(block: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let list: React.ReactNode[] | null = null
  let listKind: 'ul' | 'ol' = 'ul'
  let listStart = 1
  let lastWasText = false
  let key = 0

  const flushList = (): void => {
    if (!list) return
    // Une liste numerotee doit rendre un `<ol>` : la traiter comme du texte nu faisait perdre a la
    // fois la numerotation et le retrait, ce qui aplatissait toute enumeration ordonnee.
    out.push(
      listKind === 'ol' ? (
        <ol key={`ol-${key++}`} className="md-list" start={listStart === 1 ? undefined : listStart}>
          {list}
        </ol>
      ) : (
        <ul key={`ul-${key++}`} className="md-list">
          {list}
        </ul>
      )
    )
    list = null
    listKind = 'ul'
    listStart = 1
  }

  const lines = block.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]

    // Tableau GFM : ligne d'entête + ligne séparatrice obligatoires.
    if (
      TABLE_ROW.test(line) &&
      index + 1 < lines.length &&
      TABLE_SEPARATOR.test(lines[index + 1])
    ) {
      flushList()
      const rows = [line, lines[index + 1]]
      let next = index + 2
      while (next < lines.length && TABLE_ROW.test(lines[next])) {
        rows.push(lines[next])
        next += 1
      }
      out.push(renderTable(rows, `tbl-${key++}`))
      lastWasText = false
      index = next - 1
      continue
    }

    // Titres markdown `#`…`######`.
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      flushList()
      const Tag = `h${heading[1].length}` as 'h1'
      out.push(
        <Tag key={`h-${key++}`} className="md-h">
          {inline(heading[2])}
        </Tag>
      )
      lastWasText = false
      continue
    }

    // Filet horizontal `---` / `***` / `___`. Sans ce cas, le separateur qui precede le bloc de
    // cloture s'affichait tel quel, en tirets nus au milieu de la reponse.
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushList()
      out.push(<hr key={`hr-${key++}`} className="md-hr" />)
      lastWasText = false
      continue
    }

    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flushList()
      out.push(
        <blockquote key={`bq-${key++}`} className="md-quote">
          {inline(quote[1])}
        </blockquote>
      )
      lastWasText = false
      continue
    }

    const ordered = /^\s*(\d{1,3})[.)]\s+(.*)$/.exec(line)
    const item = ordered ? null : /^\s*[-*]\s+(.*)$/.exec(line)
    if (ordered) {
      lastWasText = false
      if (!list || listKind !== 'ol') {
        flushList()
        list = []
        listKind = 'ol'
        listStart = Number(ordered[1])
      }
      list.push(<li key={`li-${key++}`}>{inline(ordered[2])}</li>)
    } else if (item) {
      lastWasText = false
      if (!list || listKind !== 'ul') {
        flushList()
        list = []
        listKind = 'ul'
      }
      list.push(<li key={`li-${key++}`}>{inline(item[1])}</li>)
    } else if (line.trim() === '') {
      // LIGNE VIDE = SAUT DE PARAGRAPHE, pas une ligne blanche pleine (2026-10-11 : « ya
      // trop d'espacement vertical [...] ca fait scroller pour rien »). Rendue avant comme un `<br>`
      // de plus : chaque paragraphe coutait un interligne entier (≈ 22 px), et les lignes vides
      // autour d'un schema ou d'un bloc 44 a 48 px. Un seul petit separateur (`.md-para`, hauteur
      // dans ChatView.css), et seulement ENTRE deux lignes de texte : apres un titre, une liste, un
      // tableau, ou en tete / fin de bloc, la marge du bloc voisin suffit.
      flushList()
      if (lastWasText && lines.slice(index + 1).some((suite) => suite.trim() !== '')) {
        out.push(<span key={`para-${key++}`} className="md-para" aria-hidden="true" />)
      }
      lastWasText = false
    } else {
      flushList()
      out.push(
        <span key={`ln-${key++}`}>
          {lastWasText && <br />}
          {inline(line)}
        </span>
      )
      lastWasText = true
    }
  }
  flushList()
  return out
}

/** Le texte peut précéder la carte. Au clic, chercher le chemin entier dans cette réponse
 * uniquement pour ne pas jouer une version antérieure ou un fichier homonyme. */
function lecteurDeLaReponse(lien: HTMLAnchorElement, chemin: string): HTMLVideoElement | undefined {
  const lecteurs = lien
    .closest('[data-turn-id]')
    ?.querySelectorAll<HTMLVideoElement>('video[data-source-video]')
  if (!lecteurs?.length) return
  const cle = (p: string): string =>
    /^[a-z]:[\\/]/i.test(p) ? p.replaceAll('\\', '/').toLowerCase() : p
  return Array.from(lecteurs).find((v) => cle(v.dataset.sourceVideo ?? '') === cle(chemin))
}

function FileRefLink({ label, target }: { label: string; target: string }): React.ReactElement {
  const [erreur, setErreur] = useState<string>()
  const { t } = useTextesArtefactsEtBandeaux()
  const ref = parseFileRef(target)
  if (!ref) return <code className="md-ref">{label}</code>
  const ouvrir = async (lien: HTMLAnchorElement): Promise<void> => {
    setErreur(undefined)
    try {
      const video = lecteurDeLaReponse(lien, ref.path)
      if (video) {
        video.scrollIntoView({ block: 'center' })
        video.focus({ preventScroll: true })
        await video.play()
        return
      }
      const resultat = await window.api?.revealFile?.(ref.path, ref.line)
      if (!resultat?.ok) setErreur(resultat?.reason ?? 'indisponible')
    } catch {
      setErreur('indisponible')
    }
  }
  return (
    <>
      <a
        className="md-ref md-ref-link"
        href="#"
        data-path={ref.path}
        data-line={ref.line === undefined ? undefined : String(ref.line)}
        title={ref.line === undefined ? ref.path : `${ref.path}:${ref.line}`}
        onClick={(e) => {
          e.preventDefault()
          void ouvrir(e.currentTarget)
        }}
      >
        {label}
      </a>
      {erreur && (
        <span role="alert" style={{ overflowWrap: 'anywhere' }}>
          {' — '}
          {erreur === 'hors-racine' ? (
            t('markdown.horsDossier')
          ) : erreur === 'introuvable' ? (
            <Glyphe>{t('apercu.fichierIntrouvable')}</Glyphe>
          ) : (
            t('markdown.ouvertureImpossible')
          )}{' '}
          <code>{ref.path}</code>
        </span>
      )}
    </>
  )
}

function inline(line: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const re =
    // L'italique exige un contenu COLLE a ses etoiles (`*mot*`), jamais espace : sans cette regle
    // de flanquement, une multiplication ecrite `2 * 3 * 4` devenait de l'italique.
    // Un auto-lien s'arrete AVANT la ponctuation qui termine la phrase : `[^\s)]+` avalait la
    // virgule de « accessible sur http://localhost:3000, pret a… », et Windows refuse d'ouvrir
    // l'adresse ainsi salie (« ne peut trouver le fichier ») — donc le clic n'ouvrait AUCUN
    // navigateur, sans message. Le dernier caractere doit donc etre utile a l'adresse ; `/`, `=`
    // et un chiffre le restent, `. , ; : ! ?` et les guillemets ne le sont jamais.
    /\[([^\]]+)\]\(([^\s)]+)\)|(https?:\/\/[^\s)]*[^\s).,;:!?'"«»])|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|(?<![\w*])\*(?![\s*])([^*\n]*[^\s*])\*(?!\*)/g
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) out.push(line.slice(last, m.index))
    if (m[2] !== undefined) {
      out.push(
        /^https?:\/\//i.test(m[2]) ? (
          <a key={k++} href={m[2]} target="_blank" rel="noopener noreferrer">
            {m[1]}
          </a>
        ) : (
          <FileRefLink key={k++} label={m[1]} target={m[2]} />
        )
      )
    } else if (m[3] !== undefined) {
      out.push(
        <a key={k++} href={m[3]} target="_blank" rel="noopener noreferrer">
          {m[3]}
        </a>
      )
    } else if (m[4] !== undefined) {
      out.push(<code key={k++}>{m[4]}</code>)
    } else if (m[5] !== undefined) {
      // Le contenu d une mise en forme repasse par inline(), sinon une adresse en gras
      // (`**https://…**`) s affichait en texte brut, sans lien.
      out.push(<strong key={k++}>{inline(m[5])}</strong>)
    } else if (m[6] !== undefined) {
      out.push(<del key={k++}>{inline(m[6])}</del>)
    } else {
      out.push(<em key={k++}>{inline(m[7])}</em>)
    }
    last = m.index + m[0].length
  }
  if (last < line.length) out.push(line.slice(last))
  return out
}
