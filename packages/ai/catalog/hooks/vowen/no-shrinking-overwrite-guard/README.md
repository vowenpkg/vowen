# no-shrinking-overwrite-guard

Blocks a whole-file `Write` that replaces an existing file with substantially
less content than it holds.

A `Write` is create-shaped in the author\047s head and replace-shaped on disk.
An agent rewrote a 250-line lint rule as 110 lines believing it was creating a
missing file; nothing objected, because the content carried no secret and named
no protected path.

`Edit` and `MultiEdit` are not matched: they name the text they replace, so they
cannot silently discard the rest.

Bypass: `Allow shrinking-overwrite bypass`.
