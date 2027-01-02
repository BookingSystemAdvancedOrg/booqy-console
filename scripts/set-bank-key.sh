#!/usr/bin/env bash
# Stores the key to Enable Banking in the prod secret that the console reads (google-drive/cost-report),
# next to what is there, after trying it. Nothing is printed or put on a command line.
# Usage: scripts/set-bank-key.sh <the .pem file that Enable Banking saved in Downloads>
set -euo pipefail

profile=${AWS_PROFILE:-booqy-prod} region=eu-north-1 secret=google-drive/cost-report
file=${1:-}
if [[ ! -f $file ]]; then
  echo "Which file? Enable Banking saved it in Downloads: scripts/set-bank-key.sh ~/Downloads/<name>.pem" >&2
  exit 1
fi
if ! openssl rsa -in "$file" -check -noout >/dev/null 2>&1; then
  echo "That file is not a private key." >&2
  exit 1
fi
id='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
app=$(basename "$file" .pem) # the file is named after the application
while [[ ! $app =~ $id ]]; do read -rp "Application ID (shown at enablebanking.com): " app; done

# Tried before it is saved, so a wrong key never replaces one that works.
base64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
now=$(date +%s)
head=$(printf '{"typ":"JWT","alg":"RS256","kid":"%s"}' "$app" | base64url)
claims=$(printf '{"iss":"enablebanking.com","aud":"api.enablebanking.com","iat":%s,"exp":%s}' "$now" $((now + 300)) | base64url)
signature=$(printf '%s.%s' "$head" "$claims" | openssl dgst -sha256 -sign "$file" | base64url)
status=$(printf 'header = "authorization: Bearer %s.%s.%s"\n' "$head" "$claims" "$signature" |
  curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -K - https://api.enablebanking.com/application) || status=000
case $status in
  200) ;;
  000) echo "Enable Banking could not be reached. Nothing is saved; try again." >&2; exit 1 ;;
  *) echo "Enable Banking said no to this key (answer $status). Nothing is saved. Is it the file for application $app?" >&2; exit 1 ;;
esac

# The Google sign-in in the same secret is kept: only the two bank values are added.
aws secretsmanager get-secret-value --profile "$profile" --region $region --secret-id $secret --query SecretString --output text |
  jq -e --arg app "$app" --rawfile key <(openssl pkcs8 -topk8 -nocrypt -in "$file") \
    'if .client_id then . + {bank_app_id: $app, bank_private_key: $key} else error("unexpected secret") end' |
  aws secretsmanager put-secret-value --profile "$profile" --region $region --secret-id $secret \
    --secret-string file:///dev/stdin --query Name --output text >/dev/null
echo "READY: the key works and is stored. Now delete the file: whoever has it can use the connection."
