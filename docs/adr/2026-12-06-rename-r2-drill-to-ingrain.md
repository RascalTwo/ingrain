# Rename r2-drill to Ingrain

Status: Accepted, 2026-12-06

## Context and Problem Statement

r2-drill left explorables to become its own app, with its own repo and public address. "R2" already stands for Rascal Two, and "drill" alone was too generic for a repo, a subdomain and a spoken wake word. The wake word matters most: the assistant acts only on speech that starts with the app's name, so the name must survive Chrome's speech recognition and not occur in ordinary sentences.

## Decision

The app is **Ingrain**: repo `RascalTwo/ingrain` (public), address `ingrain.rascaltwo.com`, wake word "ingrain" (matched as `ingrain|in grain|engrain|ingrained`). Storage keys start fresh as `ingrain:` with no migration code, since browser storage is per site anyway and the old page held no history worth carrying. The export file is `ingrain-<deck>-progress.json`.

## Alternatives Considered

- Keep r2-drill: no rename work, but the name says nothing and "drill" is a common word in speech.
- Etch: shortest and punchiest to type, but a short, common word is easier to say by accident and for the recogniser to mishear.
- Engrave: same idea and very clear when spoken, but longer to say before every command.

## More Information

Supersedes the earlier [rename of r2-recall to r2-drill](2026-12-06-rename-r2-recall-to-r2-drill.md). The wake word's recognition is checked by voice on the live app; if Chrome hears it as something else, add that mishearing to the pattern (as "recall|rachel|recon" were).
