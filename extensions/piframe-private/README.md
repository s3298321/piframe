# piframe-private

Post-quantum encrypted private files and folders for `piframe` vaults.

## How it works

- Mark any file or folder as **Private** from the file tree context menu.
- Private files are stored in place as `<filename>.pifenc` using a zero-bloat binary envelope (`scrypt` + `HKDF-SHA-512` + `AES-256-GCM`, NIST CNSA 2.0 post-quantum compliant 256-bit keys and 512-bit key derivation).
- Inside `piframe`, private files appear in their normal sorted position with a lock badge and open/edit seamlessly in any installed viewer (`piframe-markdown`, `piframe-pdf`, `piframe-office`, `piframe-svg`, `piframe-text-editor`, etc.) once the vault is unlocked.
- Outside `piframe`—including embedded `pi` sessions and standalone `pi` TUI—only opaque ciphertext exists on disk.
- Vault locks manually, on vault switch, or on app quit; decrypted contents are never cached across files or written to disk temp files.
