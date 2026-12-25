/**
 * Commande agent « sql_query » — consulter les bases SQL en LECTURE SEULE.
 *
 * Constaté le 2026-08-06 : à qui lui demandait de consulter `CODE_EVENEMENT_RC`, l'agent répondait
 * « je n'ai aucun accès SQL » — exact, et la capacité n'existait pas. Elle existe maintenant, sous
 * garde stricte, parce que la connexion utilise le compte Windows de l'utilisateur, qui est
 * `db_datawriter` sur les bases de PRODUCTION (mesuré : UPDATE et DELETE autorisés).
 *
 * QUATRE COUCHES, et aucune ne suffit seule :
 *  1. le CATALOGUE — la cible doit être une base exploitée selon le catalogue configuré
 *     (`sql-catalog.json`), et non un nom qui y ressemble (cf. `sql-read-catalog.ts`) ;
 *  2. `decideSqlRead` — un seul SELECT, aucun point-virgule, aucune directive sqlcmd, aucun mot-clé
 *     d'écriture, rien qui sorte de la base ciblée (cf. `sql-read-guard.ts`) ;
 *  3. l'enveloppe SQL — `BEGIN TRANSACTION` … `ROLLBACK` : même si une écriture passait, elle ne
 *     serait pas validée ;
 *  4. les bornes — `SET ROWCOUNT`, `SET LOCK_TIMEOUT`, délai de requête, délai process, plafond de
 *     sortie (cf. `sqlcmd-runner.ts`).
 */
import { decideSqlRead, decrireCiblesAutorisees, type SqlReadArgs } from '../prod/sql-read-guard'
import {
  conteneurDuServeur,
  resolveSqlTargets,
  type CatalogDeps,
  type SqlTargetCatalog
} from '../prod/sql-read-catalog'
import { runSqlcmdJson } from '../prod/sqlcmd-runner'
import type { PorteProd } from '../prod/prod-gate'
import type { GuichetProd } from '../prod/prod-guichet'
import {
  aideSurLesNoms,
  nomsInvalides,
  requeteDuSchema,
  type LigneDeSchema
} from './sql-noms-proches'

/** Assez pour constater une spécificité, trop peu pour aspirer une table. */
const DEFAULT_MAX_ROWS = 200
const MAX_ROWS_CAP = 1000

export type SqlReadOutcome =
  | {
      ok: true
      rows: Record<string, unknown>[]
      rowCount: number
      truncated: boolean
      summary: string
    }
  | { ok: false; reason: string }

export interface SqlReadCommandDeps extends CatalogDeps {
  maxRows?: number
  /** Catalogue déjà résolu. Injectable pour les tests, et pour éviter une résolution par appel. */
  catalog?: SqlTargetCatalog
  /**
   * CINQUIÈME COUCHE : le point de passage de production (`prod-gate.ts`). Absent, rien ne change —
   * les quatre couches historiques s'appliquent seules. Présent, il décide AVANT la connexion si la
   * base ciblée exige une autorisation de l'utilisateur.
   */
  /**
   * La conversation d'où part le geste. Transmise telle quelle au guichet, pour que l'écran
   * d'autorisation n'apparaisse QUE dans le fil concerné (2026-09-16).
   */
  conversationId?: string
  porteProd?: PorteProd
  /** Le jeton obtenu par l'écran de saisie, quand l'utilisateur vient d'autoriser ce geste. */
  jetonProd?: string
  /**
   * LE GUICHET : au refus, il ouvre l'écran de saisie chez l'utilisateur et ATTEND. Absent, le refus
   * part tel quel (c'est le comportement des tests et des appels non interactifs).
   */
  guichetProd?: GuichetProd
  /** Lit le schéma après un nom refusé. Injectable pour les tests ; par défaut, la même base par sqlcmd. */
  lireSchema?: (query: string) => Promise<LigneDeSchema[]>
}

/**
 * Construit l'enveloppe exécutée. Publique pour être TESTÉE : c'est elle qui garantit que rien ne
 * sera validé, et une régression silencieuse ici annulerait la couche 3.
 */
export function buildReadOnlyBatch(query: string, maxRows: number): string {
  return [
    'SET NOCOUNT ON',
    // La garde traite `"…"` comme un IDENTIFIANT délimité. Or sous `sqlcmd -Q`, QUOTED_IDENTIFIER est
    // OFF (mesuré : `SESSIONPROPERTY('QUOTED_IDENTIFIER')` = 0 sur DB_ALPHA), donc `"…"` serait une
    // CHAÎNE. La sécurité tenait quand même — un contenu délimité est inerte dans les deux lectures —
    // mais elle tenait par accident, sur une prémisse fausse. On aligne le runtime sur le modèle de la
    // garde plutôt que de laisser une évolution future partir d'un raisonnement erroné (4ᵉ audit).
    'SET QUOTED_IDENTIFIER ON',
    // Ne jamais attendre derrière un verrou de production : on abandonne plutôt que de bloquer.
    'SET LOCK_TIMEOUT 5000',
    // Lectures non bloquantes : on ne pose pas de verrou partagé sur une base vivante.
    'SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED',
    `SET ROWCOUNT ${maxRows}`,
    'BEGIN TRANSACTION',
    `${query} FOR JSON PATH, INCLUDE_NULL_VALUES`,
    // ROLLBACK inconditionnel : l'enveloppe ne peut RIEN valider, par construction.
    'ROLLBACK TRANSACTION',
    'SET ROWCOUNT 0'
  ].join(';\n')
}

/**
 * `FOR JSON PATH` est ajouté inconditionnellement à la requête, ce qui fait échouer deux formes
 * parfaitement légitimes — et `SELECT COUNT(*)` est la requête la plus naturelle qu'un agent écrive.
 * L'erreur de SQL Server est exacte mais opaque : on y ajoute la marche à suivre, pour que l'agent se
 * corrige du premier coup au lieu de brûler un aller-retour.
 */
function explainSqlError(detail: string, ciblesConnues?: string): string {
  if (/\bMsg (?:13605|13600)\b/.test(detail)) {
    return `${detail} — la lecture est enveloppée dans FOR JSON : donne un alias à chaque colonne calculée, par exemple SELECT COUNT(*) AS n.`
  }
  if (/\bMsg 13601\b/.test(detail)) {
    return `${detail} — deux colonnes portent le même nom : donne un alias distinct à chacune plutôt qu’un SELECT *.`
  }
  if (ciblesConnues && /\bMsg (?:911|4060)\b/.test(detail)) {
    return `${detail} — ${ciblesConnues}`
  }
  return detail
}

/**
 * Le refus d'un nom deviné, complété des vrais noms (cf. `sql-noms-proches.ts`). La lecture du schéma
 * vise la base que la décision vient d'admettre : aucun accès de plus. Elle ne remplace jamais le refus :
 * si elle échoue, il repart tel quel.
 */
async function avecLesVraisNoms(
  reason: string,
  query: string,
  lireSchema: NonNullable<SqlReadCommandDeps['lireSchema']>
): Promise<string> {
  const noms = nomsInvalides(reason)
  const schema = requeteDuSchema(noms, query)
  if (!schema) return reason
  const lignes = await lireSchema(schema).catch(() => undefined)
  const aide = lignes ? aideSurLesNoms(noms, lignes) : ''
  return aide ? `${reason} — ${aide}` : reason
}

export async function runSqlRead(
  args: SqlReadArgs,
  deps: SqlReadCommandDeps = {}
): Promise<SqlReadOutcome> {
  const catalogue = deps.catalog ?? (await resolveSqlTargets(deps))
  const decision = decideSqlRead(args, catalogue)
  if (!decision.allowed) return { ok: false, reason: decision.reason }

  // LE POINT DE PASSAGE EST ICI, DANS LA FONCTION, et pas chez l'appelant : un garde placé sur le
  // site d'appel se contourne en ajoutant un second appelant. La base retenue est celle de la
  // DÉCISION, jamais l'argument brut du modèle — celui-ci a pu être normalisé ou refusé entre-temps.
  // fix-ok: runSqlRead ne transmettait que decision.database à la porte, jamais decision.server — donc SRV-DEV\DEV déclaré non-prod restait refusé ; mesuré rouge (exit 1) puis vert par sql-read-command.porte-prod-serveur.test.ts (tour 41d5a982-93d1-4933-be80-e8ea1fbc7bbf)
  if (deps.porteProd) {
    const verdict = deps.porteProd.verifier({
      nature: 'base',
      nom: decision.database,
      serveur: decision.server,
      operation: 'sql-read',
      ...(deps.conversationId ? { conversationId: deps.conversationId } : {}),
      ...(deps.jetonProd ? { jeton: deps.jetonProd } : {})
    })
    if (!verdict.autorise) {
      // Le refus n'est pas une fin : on ouvre l'écran de saisie et on attend le jeton, puis on
      // REJOUE le même geste. Sans ce rattrapage, l'utilisateur lit un refus sans aucun moyen
      // d'autoriser — et c'est au modèle qu'on demanderait de recommencer, alors qu'il est
      // justement la pièce qui n'a pas le droit de décider.
      // L'IDENTIFIANT DE CONVERSATION VOYAGE AVEC LA DEMANDE : l'écran d'autorisation vit dans le
      // fil, et sans lui la question s'affichait au bas de toutes les conversations.
      const reponse = deps.guichetProd
        ? await deps.guichetProd.demander({
            ...verdict.demande,
            niveau: verdict.niveau,
            ...(deps.conversationId ? { conversationId: deps.conversationId } : {})
          })
        : undefined
      if (!reponse) return { ok: false, reason: verdict.motif }
      // UNE seule reprise : un jeton refusé est déjà brûlé par le coffre, en redemander en boucle
      // ne ferait que rouvrir l'écran indéfiniment.
      const reprise = deps.porteProd.verifier({
        nature: 'base',
        nom: decision.database,
        serveur: decision.server,
        operation: 'sql-read',
        ...(deps.conversationId ? { conversationId: deps.conversationId } : {}),
        ...(reponse.type === 'jeton' ? { jeton: reponse.valeur } : { confirme: true })
      })
      if (!reprise.autorise) return { ok: false, reason: reprise.motif }
    }
  }

  const maxRows = Math.min(MAX_ROWS_CAP, Math.max(1, Math.trunc(deps.maxRows ?? DEFAULT_MAX_ROWS)))
  // On demande UNE ligne de plus que le plafond annoncé : c'est ce qui permet de distinguer un
  // résultat complet de exactement `maxRows` lignes d'un résultat réellement coupé. Sans ce +1, un
  // résultat complet de 200 lignes était annoncé « tronqué » et l'agent affinait une requête déjà
  // exhaustive (3ᵉ audit du 2026-08-07).
  const batch = buildReadOnlyBatch(decision.query, maxRows + 1)

  // Un serveur de dev servi par un conteneur Docker se lit par le sqlcmd du conteneur. Le conteneur
  // vient du CATALOGUE, pour le serveur de la décision : jamais d'un argument du modèle.
  const conteneur = conteneurDuServeur(decision.server)
  const ciblesConnues = decrireCiblesAutorisees(catalogue, {
    server: decision.server,
    inclureServeurs: true
  })
  const lire = (lot: string): ReturnType<typeof runSqlcmdJson> =>
    runSqlcmdJson(decision.server, decision.database, lot, { ...deps, conteneur }, (detail) =>
      explainSqlError(detail, ciblesConnues)
    )
  const resultat = await lire(batch)
  if (!resultat.ok) {
    const lireSchema =
      deps.lireSchema ??
      (async (schema: string): Promise<LigneDeSchema[]> => {
        const r = await lire(buildReadOnlyBatch(schema, MAX_ROWS_CAP))
        return r.ok ? (r.rows as unknown as LigneDeSchema[]) : []
      })
    return {
      ok: false,
      reason: await avecLesVraisNoms(resultat.reason, decision.query, lireSchema)
    }
  }

  if (resultat.rows.length === 0) {
    return {
      ok: true,
      rows: [],
      rowCount: 0,
      truncated: false,
      summary: 'Aucune ligne : la requête est valide et ne ramène rien.'
    }
  }
  // La ligne excédentaire demandée plus haut ne sert qu'à DÉTECTER la coupure : on ne la rend pas.
  const truncated = resultat.rows.length > maxRows
  const visibles = truncated ? resultat.rows.slice(0, maxRows) : resultat.rows
  return {
    ok: true,
    rows: visibles,
    rowCount: visibles.length,
    truncated,
    summary: `${visibles.length} ligne(s) sur ${decision.database}@${decision.server}${
      truncated ? ` — plafond de ${maxRows} atteint, affine la requête` : ''
    }.`
  }
}
