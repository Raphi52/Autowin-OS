"""Telecharge les commits de GitHub PENDANT que l'app tourne ; le lancement suivant les applique.

POURQUOI (conv-315, 2026-12-25). Le lanceur attendait `git fetch` avant tout le reste : 2 a 3 s a chaque
lancement de decembre, jusqu'a 40 s quand le reseau est muet. Ce processus est DETACHE du lanceur, qui
quitte des que la fenetre apparait. L'app interroge aussi GitHub (src/main/git/git-update.ts), mais une
version qui ne demarre plus ne le ferait jamais, donc ne recevrait jamais son correctif : d'ou ce
telechargement-ci, lance que l'app demarre ou non.

Usage : py -3 scripts/launch_dev_telechargement.py [racine du depot]
"""

from __future__ import annotations

import subprocess
import sys
from datetime import datetime
from pathlib import Path

DELAI_S = 40
CREATE_NO_WINDOW = 0x08000000


def telecharger(racine: Path, delai_s: float = DELAI_S) -> str:
    """`fetch` seul : il ne touche pas a l'arbre de travail. Rend la ligne a journaliser."""
    try:
        fin = subprocess.run(  # noqa: S603 - arguments fixes
            ["git", "fetch", "origin", "main"],
            cwd=str(racine),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=delai_s,
            check=False,
            creationflags=CREATE_NO_WINDOW,
        )
    except subprocess.TimeoutExpired:
        return f"telechargement: GitHub muet depuis {delai_s:g} s, abandonne"
    except OSError as erreur:
        return f"telechargement: impossible ({erreur})"
    if fin.returncode == 0:
        return "telechargement: fait, applique au prochain lancement s'il y a du nouveau"
    motif = (fin.stderr or "").strip().splitlines()
    return f"telechargement: refuse par git ({motif[0] if motif else f'code {fin.returncode}'})"


if __name__ == "__main__":
    depot = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent
    ligne = telecharger(depot)
    journal = depot / ".autowin-data" / "launch-dev.log"
    journal.parent.mkdir(parents=True, exist_ok=True)
    with journal.open("ab") as sortie:
        sortie.write(f"{datetime.now().isoformat(timespec='milliseconds')} {ligne}\n".encode())
