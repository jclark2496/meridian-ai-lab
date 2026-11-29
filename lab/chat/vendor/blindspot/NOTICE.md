# Blindspot rules (vendored)

`rules.js` is an unmodified copy of `extension/rules.js` from
[jclark2496/blindspot](https://github.com/jclark2496/blindspot).

- Tag: `v0.2.1`
- Commit: `86ca3fee81a91ba905e7a65779cc70792fdfb5e3`
- SHA-256 of `rules.js`: `3fefea9b7784b33c26d084b0133e971c38e54b2a54bd2eddb72445503427828a`
- Licence: MIT, see `LICENSE` in this folder.

The file is a browser script with no exports. `lib/blindspot.js` loads it in a `vm`
context and reads `scanContent` from it, so the file itself is never edited. A test checks
the SHA-256 above. To update, replace the file from a newer tag and update this notice.
