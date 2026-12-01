#!/usr/bin/env bash
# Save the Lever API key into the macOS Keychain via a native hidden-input dialog, then verify it.
#
#   npm run save-key
#
# Why a dialog: the interactive `security ... -w` prompt silently truncates at 128 chars (Lever keys
# can be ~645), and clipboard-based one-liners break when copying the command replaces the key.
# The key is never printed; only its length and Lever's HTTP status are shown.
set -euo pipefail

SERVICE="${LEVER_KEYCHAIN_SERVICE:-lever-api-key}"

KEY="$(osascript <<'OSA' 2>/dev/null || true
try
  set r to display dialog "Paste your Lever API key, then click Save." & return & return & ¬
    "It is stored in the macOS Keychain (item: lever-api-key) and never shown." ¬
    default answer "" with hidden answer with title "Lever MCP server" ¬
    buttons {"Cancel", "Save"} default button "Save" cancel button "Cancel" ¬
    with icon note giving up after 300
  if gave up of r then return ""
  return text returned of r
on error
  return ""
end try
OSA
)"
KEY="$(printf '%s' "$KEY" | tr -d '\r\n')"

if [ -z "$KEY" ]; then
  echo "Cancelled or nothing entered. Nothing saved." >&2; exit 1
fi
case "$KEY" in
  *[[:space:]]*|*security*|*pbpaste*|*'$('*)
    echo "That doesn't look like an API key (it contains spaces or command text). Nothing saved." >&2
    exit 1 ;;
esac

security add-generic-password -U -a "$USER" -s "$SERVICE" -w "$KEY"
echo "Saved to Keychain item '$SERVICE' (${#KEY} chars)."

code=$(curl -s -o /dev/null -w '%{http_code}' -u "$KEY:" "https://api.lever.co/v1/postings?limit=1")
case "$code" in
  200) echo "Lever check: 200 OK, key works." ;;
  401|403) echo "Lever check: $code, Lever rejected the key (wrong value, or missing permissions)."; exit 2 ;;
  *) echo "Lever check: HTTP $code" ;;
esac
