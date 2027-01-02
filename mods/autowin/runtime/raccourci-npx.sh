# Raccourci de `npx` pour les agents, lu avant chaque commande Bash (CLAUDE_ENV_FILE, src/main/providers/claude.ts).
# Un outil déjà installé dans le projet part tout de suite : le vrai `npx` démarre Node deux à trois fois
# avant lui, environ 1,5 s par appel sous Windows, à chaque vérification. Options, version demandée et
# paquet à télécharger reviennent au vrai `npx`.
# Une fonction, pas un dossier de plus dans PATH : PowerShell y trouverait ce fichier avant le vrai `npx`
# et ne saurait pas l'exécuter.
npx() {
  case "${1-}" in
    '' | -* | */* | *@*) ;;
    *)
      local dossier=$PWD outil
      while [ -n "$dossier" ]; do
        outil=$dossier/node_modules/.bin/$1
        if [ -f "$outil" ]; then
          shift
          PATH="$dossier/node_modules/.bin:$PATH" "$outil" "$@"
          return
        fi
        dossier=${dossier%/*}
      done
      ;;
  esac
  command npx "$@"
}
