#!/usr/bin/env bash
# Save the Lever API key into the macOS Keychain via a native hidden-input dialog, then verify it.
#
#   npm run save-key              # standard setup  → Keychain item "lever-api-key"
#   npm run save-key:restricted   # restricted setup → Keychain item "lever-api-key-restricted"
#
# Why a dialog: the interactive `security ... -w` prompt silently truncates at 128 chars (Lever keys
# can be ~645), and clipboard-based one-liners break when copying the command replaces the key.
# The key is never printed; only its length and Lever's HTTP status are shown. It is also never
# passed as a command-line argument (which other processes could see in `ps`): it goes to
# `security` and `curl` on standard input, via the shell's built-in printf.
set -euo pipefail

SERVICE="${LEVER_KEYCHAIN_SERVICE:-lever-api-key}"

# The item name reaches the dialog as an argument (it is not secret); the key itself never does.
KEY="$(osascript - "$SERVICE" <<'OSA' 2>/dev/null || true
on run argv
try
  set r to display dialog "Paste your Lever API key, then click Save." & return & return & ¬
    "It is stored in the macOS Keychain (item: " & (item 1 of argv) & ") and never shown." ¬
    default answer "" with hidden answer with title "Lever MCP server" ¬
    buttons {"Cancel", "Save"} default button "Save" cancel button "Cancel" ¬
    with icon note giving up after 300
  if gave up of r then return ""
  return text returned of r
on error
  return ""
end try
end run
OSA
)"
KEY="$(printf '%s' "$KEY" | tr -d '\r\n')"

if [ -z "$KEY" ]; then
  echo "Cancelled or nothing entered. Nothing saved." >&2; exit 1
fi
# Lever keys use URL-safe/base64 characters only. Checking this also makes the key safe to quote
# inside the commands sent to `security -i` and `curl -K` below.
if ! [[ "$KEY" =~ ^[A-Za-z0-9._~+/=-]+$ ]]; then
  echo "That doesn't look like an API key (it contains spaces, quotes or other unexpected characters). Nothing saved." >&2
  exit 1
fi
if [[ ! "$SERVICE" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "LEVER_KEYCHAIN_SERVICE may only contain letters, digits, dot, underscore and hyphen." >&2
  exit 1
fi

# `security -i` reads commands from stdin, so the key never appears in the process list.
printf 'add-generic-password -U -a "%s" -s "%s" -w "%s"\n' "$USER" "$SERVICE" "$KEY" | security -i >/dev/null
stored="$(security find-generic-password -s "$SERVICE" -w 2>/dev/null | tr -d '\n' | wc -c | tr -d ' ')"
if [ "$stored" != "${#KEY}" ]; then
  echo "The Keychain did not store the full key (expected ${#KEY} chars, found ${stored:-0})." >&2
  exit 1
fi
echo "Saved to Keychain item '$SERVICE' (${#KEY} chars)."

# curl reads its credentials from a config on stdin (-K -), again keeping the key out of `ps`.
BASE="${LEVER_API_BASE:-https://api.lever.co/v1}"
code=$(printf 'user = "%s:"\n' "$KEY" | curl -s -o /dev/null -w '%{http_code}' -K - "${BASE%/}/postings?limit=1")
case "$code" in
  200) echo "Lever check: 200 OK, key works." ;;
  401|403) echo "Lever check: $code, Lever rejected the key (wrong value, or missing permissions)."; exit 2 ;;
  *) echo "Lever check: HTTP $code" ;;
esac
