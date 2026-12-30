' Lance le relais Alexa sans fenetre (raccourci du dossier Demarrage de Windows).
' wscript n'a pas de console : lancer node directement laisserait une fenetre noire ouverte.
' Relais deja lance : le second trouve le port pris, le note dans relais.log et s'arrete.
Option Explicit

Dim shell, fso, relais
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
relais = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "relais.mjs")

' 0 = fenetre masquee, False = ne pas attendre la fin.
shell.Run "node """ & relais & """", 0, False
