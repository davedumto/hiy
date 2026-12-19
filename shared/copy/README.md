# Canonical copy

`en.json` is the single source of user-facing text for every platform (decision D-051).
Keys follow `feature.screen.element` (D-052); `common.*` and `error.*` are shared.
`pending.json` lists deck lines whose screens are not built yet; they must not be used in code.

After editing `en.json`, sync the bundled copy that the Swift package ships:

    cp shared/copy/en.json ios/Packages/HiyKit/Sources/HiyCore/Resources/copy-en.json

`CopyTests` fails if the two files differ.
