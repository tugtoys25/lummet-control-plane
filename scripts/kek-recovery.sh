#!/usr/bin/env bash
# Owner's side of the one-time key recovery (docs/KEY_RECOVERY.md). Needs openssl. Run on a device you control.
#   bash scripts/kek-recovery.sh make-keys          create your key pair (asks for a passphrase)
#   bash scripts/kek-recovery.sh open <key id>      open the sealed text from the console
set -euo pipefail
umask 077
DIR="${KEK_DIR:-$HOME/kek-recovery}"
fingerprint() { sha256sum < "$DIR/public.der" | cut -c1-16; }

case "${1:-}" in
  make-keys)
    mkdir -p "$DIR"
    if [ -e "$DIR/private.pem" ]; then echo "A key pair already exists in $DIR (remove the folder to start again)."; exit 1; fi
    echo "Choose a passphrase for your private key. openssl asks for it twice, then once more."
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -aes-256-cbc -out "$DIR/private.pem"
    openssl pkey -in "$DIR/private.pem" -pubout -outform DER -out "$DIR/public.der"
    echo; echo "Value for the Worker secret KEK_ESCROW_PUBLIC_KEY (public, one line):"
    base64 < "$DIR/public.der" | tr -d '\n'; echo
    echo; echo "Fingerprint: $(fingerprint)"
    ;;
  open)
    ID="${2:?usage: open <key id shown in the console>}"
    printf 'Paste the sealed text, then press Enter: '
    IFS= read -r SEALED
    KEK=$(printf '%s' "$SEALED" | tr -d ' \r' | base64 -d | openssl pkeyutl -decrypt -inkey "$DIR/private.pem" \
      -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -pkeyopt rsa_mgf1_md:sha256)
    GOT=$(printf '%s' "$KEK" | base64 -d | sha256sum | cut -c1-8)
    if [ "$GOT" != "$ID" ]; then echo "Key id $GOT does not match $ID. Nothing is shown."; exit 1; fi
    echo "Key id $GOT matches."
    printf 'Open your password manager, then press Enter to show the key once... '; read -r _
    printf '\n%s\n\n' "$KEK"
    printf 'Saved it? Press Enter to clear the screen... '; read -r _
    printf '\033[H\033[2J\033[3J'
    echo "Done. Now delete KEK_ESCROW_PUBLIC_KEY from the Worker."
    ;;
  *) echo "usage: kek-recovery.sh make-keys | open <key id>"; exit 2 ;;
esac
