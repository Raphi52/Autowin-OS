import { redigerTexte } from '../../shared/trace-redact'
import { masquerValeurs } from '../app/coffre-cles'
import { signesDeLaLigne, type Signe } from './signes-du-flux'
import type { QuiOnAttend } from './verdict-attente'

/**
 * LES GESTES QUI SORTENT DU POSTE (envoi, base, publication) et dont rien ne dit s'ils ont abouti.
 *
 * Relancer un modèle après un tel geste risque de le faire deux fois. Dans le doute, on compte donc
 * le geste comme extérieur : l'erreur ne coûte qu'une main rendue.
 */

const COMMANDES_EXTERNES: readonly RegExp[] = [
  /\bgit\b[^|;&\n]*\s(?:push|send-email)\b/iu,
  /\bgh\s+(?:pr|issue|release|repo|workflow|run|gist|secret|variable|label)\s+(?!(?:view|list|status|diff|checks|watch|download|clone|checkout)\b)\w/iu,
  /\bgh\s+api\b[^\n]*(?:-X\s*|--method[ =])(?!GET\b)\w|\bgh\s+api\b[^\n]*\s(?:-[fF]|--(?:raw-)?field|--input)\b/iu,
  /\b(?:npm|pnpm|yarn|dotnet\s+nuget|nuget|cargo|gem|twine|poetry|vsce)\s+(?:publish|push|upload|unpublish|deprecate|dist-tag)\b/iu,
  /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?[\w:-]*(?:publi|deploy|deploi|release|mettre-en)[\w:-]*/iu,
  /\bcurl(?:\.exe)?\b[^|;\n]*\s(?:-X\s*(?!GET\b|HEAD\b)\w|--request[ =](?!GET\b|HEAD\b)\w|-d\b|--data|--json\b|-F\b|--form|-T\b|--upload-file)/iu,
  /\bwget\b[^|;\n]*--(?:post|method|body)/iu,
  /\b(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b[^|;\n]*-Method\s+['"]?(?!GET\b|HEAD\b)\w/iu,
  /\b(?:Send-MailMessage|Invoke-Sqlcmd|sqlcmd|bcp|sqlpackage|psql|mysql|mongosh?|redis-cli|sendmail)(?:\.exe)?\b/iu,
  /\b(?:ssh|scp|sftp|rsync|rclone|kubectl|helm|terraform|ansible-playbook|msdeploy|wrangler|vercel|netlify|firebase|flyctl)(?:\.exe)?\s/iu,
  /\b(?:docker|podman)\s+(?:image\s+)?push\b/iu,
  /\b(?:aws|az|gcloud|gsutil)(?:\.cmd|\.exe)?\s/iu,
  /[\w./\\-]*(?:deploy|deploi|publier|publish|envoyer|mettre-en)[\w-]*\.(?:mjs|cjs|js|ts|ps1|sh|py|cmd|bat)\b/iu
]

/** Un outil branché de l'extérieur (MCP) : seul un nom de pure lecture le met hors de cause. */
const OUTIL_BRANCHE = /mcp/iu
const NOM_DE_LECTURE =
  /(?:^|_|-|\b)(?:get|list|read|search|query|find|fetch|view|show|status|etat|lire|describe|browse|proprietaire)(?:_|-|\b|$)/iu

export function estGesteExterne(qui: QuiOnAttend, nom: string): boolean {
  if (qui === 'commande') return COMMANDES_EXTERNES.some((forme) => forme.test(nom))
  return qui === 'outil-app' && OUTIL_BRANCHE.test(nom) && !NOM_DE_LECTURE.test(nom)
}

/** Suit les gestes extérieurs d'un appel, signe après signe. */
export class GestesExternes {
  private readonly connus = new Map<string, string>()
  private readonly ouverts = new Map<string, string>()
  private readonly douteux = new Set<string>()

  recevoir(signe: Signe): void {
    if (signe.type === 'ouvre') {
      // Une commande passée en tâche de fond a déjà rendu la main : son vrai sort arrive avec la tâche.
      const nom =
        (signe.lancePar && this.connus.get(signe.lancePar)) ??
        (estGesteExterne(signe.qui, signe.nom) ? signe.nom : undefined)
      if (!nom) return
      this.connus.set(signe.id, nom)
      this.ouverts.set(signe.id, nom)
      return
    }
    if (signe.type !== 'ferme') return
    const nom = this.ouverts.get(signe.id)
    if (nom === undefined) return
    this.ouverts.delete(signe.id)
    // La même commande qui réussit ensuite donne la réponse qui manquait.
    if (signe.echec) this.douteux.add(nom)
    else this.douteux.delete(nom)
  }

  /** Sans réponse, ou en échec : un envoi refusé après coup a pu partir. */
  nonConfirmes(): string[] {
    return [...new Set([...this.douteux, ...this.ouverts.values()])].map((nom) =>
      redigerTexte(masquerValeurs(nom)).replace(/\s+/gu, ' ').trim().slice(0, 200)
    )
  }
}

/** Les mêmes, relus dans la sortie entière d'un appel qui a tourné sans l'app. */
export function gestesNonConfirmes(provider: string, lignes: readonly string[]): string[] {
  const gestes = new GestesExternes()
  for (const ligne of lignes)
    for (const signe of signesDeLaLigne(provider, ligne)) gestes.recevoir(signe)
  return gestes.nonConfirmes()
}
