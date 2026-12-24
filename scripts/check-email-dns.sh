#!/usr/bin/env bash
# Checks that nyumbasync.co.ke is set up to send and receive mail through Zoho.
#   scripts/check-email-dns.sh [domain] [dkim-selector]
D="${1:-nyumbasync.co.ke}"; SEL="${2:-zmail}"
ok=0; bad=0
pass(){ echo "  PASS  $1"; ok=$((ok+1)); }
fail(){ echo "  FAIL  $1"; bad=$((bad+1)); }
q(){ dig +short @1.1.1.1 "$@" | tr -d '"' ; }

echo "MX (inbound mail)"
mx=$(q MX "$D")
echo "$mx" | grep -qi "mx.zoho.com" && pass "points at Zoho" || fail "expected mx.zoho.com / mx2.zoho.com / mx3.zoho.com, found: ${mx:-nothing}"
echo "$mx" | grep -qi "^[0-9]* $D\.\?$" && fail "an MX record points at $D itself (remove it)"

echo "SPF"
spf=$(q TXT "$D" | grep -i "^v=spf1")
[ -n "$spf" ] && echo "$spf" | grep -qi "include:zoho.com" && pass "$spf" || fail "need: v=spf1 include:zoho.com ~all (found: ${spf:-none})"
[ "$(q TXT "$D" | grep -ci '^v=spf1')" -gt 1 ] && fail "more than one SPF record; merge them into one"

echo "DKIM ($SEL._domainkey)"
dk=$(q TXT "$SEL._domainkey.$D")
echo "$dk" | grep -qi "v=DKIM1" && pass "key published" || fail "no DKIM key at $SEL._domainkey.$D (generate it in Zoho Mail admin)"

echo "DMARC"
dm=$(q TXT "_dmarc.$D")
echo "$dm" | grep -qi "^v=DMARC1" && pass "$dm" || fail "no _dmarc record"

echo; echo "$ok passed, $bad failed"; [ "$bad" -eq 0 ]
