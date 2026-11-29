# Recovering CREDENTIAL_KEK (one time)

Use only when nobody holds a copy of the key. Try staging first. Do not change `CREDENTIAL_KEK`.

1. On your device: `bash scripts/kek-recovery.sh make-keys`.
2. Cloudflare > the control-plane Worker > Settings > Variables and Secrets: add **Secret** `KEK_ESCROW_PUBLIC_KEY` with the printed line; deploy.
3. Console > SaaS > Key rotation (super admin): check the public key fingerprint equals yours, tap **Seal the key for recovery**.
4. `bash scripts/kek-recovery.sh open <current key id>`, paste the sealed text, save the key in a password manager.
5. Delete the `KEK_ESCROW_PUBLIC_KEY` secret (this switches the feature off) and `~/kek-recovery`.
6. Remove the feature: revert the commit that added it.

Never paste the key into chats, tickets or logs. If it was exposed, follow docs/KEY_ROTATION.md.
