export type ArtifactEncoding = 'utf8' | 'base64'

// Le classement sert à la création des cartes et à la relecture des anciennes conversations,
// où les extensions inconnues à l'époque sont encore enregistrées comme « binary ».
const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'cs',
  'java',
  'kt',
  'rs',
  'go',
  'c',
  'h',
  'cpp',
  'hpp',
  'css',
  'scss',
  'less',
  'sql',
  'sh',
  'ps1',
  'bat',
  'cmd',
  'ini',
  'env',
  'cfg',
  'gd',
  'godot',
  'tscn',
  'tres',
  'gdshader',
  'gdextension'
])

export function estFichierSource(chemin: string): boolean {
  const extension = /\.([^.\\/]+)$/u.exec(chemin)?.[1]
  return !!extension && CODE_EXTENSIONS.has(extension.toLowerCase())
}

/** Un catalogue de langues modifié avec le code n'est pas un export de données. */
export function estTableDeTraduction(chemin: string): boolean {
  return /(?:^|[\\/])(?:traductions|translations|locales|i18n|l10n)[\\/].+\.[ct]sv$/iu.test(chemin)
}

export type ArtifactKind =
  | 'image'
  | 'vector'
  | 'markdown'
  | 'text'
  | 'code'
  | 'diff'
  | 'structured-data'
  | 'table'
  | 'diagram'
  | 'pdf'
  | 'document'
  | 'presentation'
  | 'spreadsheet'
  | 'notebook'
  | 'audio'
  | 'video'
  | 'web'
  | 'archive'
  | 'model3d'
  | 'font'
  | 'executable'
  | 'binary'

export interface ArtifactSource {
  provider: string
  model?: string
  tool?: string
  originalPath?: string
  url?: string
}

/**
 * Contrat supplier-agnostic d'un résultat produit par un modèle.
 *
 * `content` est borné par l'adaptateur provider. Les fichiers plus gros restent référencés par `path`
 * et sont lus par l'IPC sécurisé du chat, jamais via une URL `file://` exposée au renderer.
 */
export interface ChatArtifact {
  id: string
  name: string
  mimeType: string
  kind: ArtifactKind
  size: number
  createdAt: number
  /** Aperçu ouvert dès l'arrivée dans le fil, hors des piles de captures de travail. */
  openInChat?: boolean
  encoding?: ArtifactEncoding
  content?: string
  path?: string
  url?: string
  /** Vidéo : images/s MESURÉES par ffprobe (`show_video`). Absent = le lecteur suppose 30 et l'affiche. */
  fps?: number
  /** Vidéo : nombre d'images mesuré par ffprobe (`nb_frames`), quand le conteneur le donne. */
  images?: number
  source: ArtifactSource
}

/** Shape tolérante reçue d'un adaptateur avant normalisation et attribution. */
export interface ProviderArtifactCandidate {
  id?: string
  name?: string
  mimeType?: string
  kind?: ArtifactKind
  size?: number
  encoding?: ArtifactEncoding
  content?: string
  path?: string
  url?: string
  tool?: string
}
