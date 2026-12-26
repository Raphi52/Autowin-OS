"""Le moteur deja compile peut-il servir a CE lancement ? Sinon, on compile comme d'habitude.

POURQUOI (2026-12-25). `npm run dev` recompilait le moteur a chaque lancement, 12,9 a 15,3 s en
decembre, alors que l'app l'avait souvent deja compile en coulisse (`compilerLeMoteur`,
src/main/providers/relance-auto-moteur.ts). `electron-vite dev --rendererOnly` saute cette etape, mais
reprend `out/` SANS verifier qu'il est a jour : c'est ce module qui le prouve.

JAMAIS DE CODE PERIME. La preuve est le manifeste ecrit par la compilation elle-meme
(`scripts/moteur-compile.mjs`) : chaque source qu'elle a lue, chaque fichier qu'elle a produit. Le
moteur (`main/`) et le code de liaison (`preload/`) sont juges ensemble : depareilles, ils ne sont
jamais lances. Au moindre doute, la reponse est non, avec sa raison.

Usage : importe par `launch_dev.py`. Un `npm run dev` tape a la main le lance par `moteurDejaCompile`
(scripts/moteur-compile.mjs) : `py -3 scripts/launch_dev_moteur.py <racine>` ecrit ["issue", "detail"].
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

MANIFESTE = "moteur-compile.json"
FORMAT = 1
CIBLES = ("main", "preload")
# Celui de `compilerLeMoteur` (DOSSIER_MOTEUR_GARDE). Sous la racine : les cartes de sources portent des
# chemins relatifs, justes seulement a la meme profondeur que `out/`.
GARDE = ".autowin-moteur"


def _condense(chemin: Path | str) -> str:
    with open(chemin, "rb") as fichier:
        return hashlib.sha256(fichier.read()).hexdigest()


def _source_inchangee(chemin: str, attendu: dict | None) -> bool:
    """Taille et date d'abord ; le contenu tranche quand la date differe (git reecrit des fichiers
    identiques en changeant de branche). Un texte et non un `Path` : sur mille fichiers a chaque
    lancement, construire les `Path` coutait un tiers du controle."""
    try:
        etat = os.stat(chemin)
    except FileNotFoundError:
        return attendu is None
    if attendu is None or etat.st_size != attendu["taille"]:
        return False
    return etat.st_mtime_ns // 1_000_000 == attendu["modifieMs"] or _condense(chemin) == attendu["sha256"]


def _fichier_abime(base: Path, fichiers: dict) -> str | None:
    """Le premier fichier produit absent, tronque ou d'une autre compilation ; None si tout y est.
    Les cartes de sources ne s'executent pas : leur taille suffit."""
    for nom, attendu in fichiers.items():
        chemin = base / nom
        if not chemin.is_file() or chemin.stat().st_size != attendu["taille"]:
            return nom
        if not nom.endswith(".map") and _condense(chemin) != attendu["sha256"]:
            return nom
    return None


def refus(racine: Path, base: Path) -> str | None:
    """Pourquoi la compilation rangee dans `base` ne peut pas servir ; None si elle est a jour."""
    try:
        manifeste = json.loads((base / MANIFESTE).read_bytes())
        if manifeste["format"] != FORMAT:
            return "manifeste d'un autre format"
        fichiers = manifeste["fichiers"]
        if any(f"{cible}/index.js" not in fichiers for cible in CIBLES):
            return "manifeste incomplet"
        sources = manifeste["sources"]
        if not sources:
            return "manifeste sans source"
        for nom, attendu in sources.items():
            if not _source_inchangee(f"{racine}/{nom}", attendu):
                return f"{nom} a change"
        abime = _fichier_abime(base, fichiers)
        return f"{abime} absent ou different" if abime else None
    except FileNotFoundError:
        return "aucune compilation connue"
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as erreur:
        return f"manifeste illisible ({type(erreur).__name__})"


def _mettre_en_place(garde: Path, sortie: Path) -> None:
    """Deplace la compilation gardee dans `out/`. Le manifeste part en premier et arrive en dernier : un
    deplacement interrompu compte comme une compilation absente. Les fichiers prennent l'heure du
    lancement, comme une compilation : le journal des gels date par elle le code qui tournait."""
    (sortie / MANIFESTE).unlink(missing_ok=True)
    for cible in CIBLES:
        if (sortie / cible).exists():
            shutil.rmtree(sortie / cible)
    sortie.mkdir(exist_ok=True)
    for cible in CIBLES:
        os.replace(garde / cible, sortie / cible)
        for fichier in (sortie / cible).rglob("*"):
            os.utime(fichier)
    os.replace(garde / MANIFESTE, sortie / MANIFESTE)


def preparer_moteur(racine: Path) -> tuple[str, str]:
    """(issue, detail). Issues : « en-place » (`out/` est deja a jour), « repris » (la compilation de
    coulisse vient d'y etre deplacee), « a-compiler ». Un doute ou une panne de disque fait compiler."""
    sortie = racine / "out"
    try:
        # Un `.env` changerait le code compile selon le mode (lancement ou coulisse) : pas de reprise.
        if any(racine.glob(".env*")):
            return "a-compiler", "un fichier .env est present"
        motif = refus(racine, sortie)
        if motif is None:
            # Prouve a jour a l'instant : son heure le dit aussi a src/main/gates/bundle-perime.ts, qui le
            # croirait perime apres une source reecrite a l'identique.
            os.utime(sortie / "main" / "index.js")
            return "en-place", "out/ correspond aux sources"
        motif_garde = refus(racine, racine / GARDE)
        if motif_garde is None:
            _mettre_en_place(racine / GARDE, sortie)
            return "repris", f"compilation de coulisse mise en place ({motif})"
        return "a-compiler", f"out/ : {motif} ; coulisse : {motif_garde}"
    except OSError as erreur:
        return "a-compiler", f"controle impossible ({erreur})"


if __name__ == "__main__":
    print(json.dumps(preparer_moteur(Path(sys.argv[1]))))
