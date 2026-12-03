#!/usr/bin/env bash
# Places one order that pays and one that is declined, then shows their final status.
set -euo pipefail
API=${API:-http://localhost:3000}

place() {
  curl -fsS -X POST "$API/orders" -H 'content-type: application/json' -d "$1" | sed -E 's/.*"id":"([^"]+)".*/\1/'
}

ok=$(place '{"customerId":"c-1","items":[{"sku":"KEYBOARD","quantity":1,"unitPriceCents":450000}]}')
declined=$(place '{"customerId":"c-2","items":[{"sku":"LAPTOP","quantity":1,"unitPriceCents":9000000}]}')
echo "Placed orders: $ok (should confirm), $declined (should be declined)"

sleep 3
for id in "$ok" "$declined"; do
  curl -fsS "$API/orders/$id"; echo
done
