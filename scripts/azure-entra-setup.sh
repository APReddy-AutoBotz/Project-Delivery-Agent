#!/usr/bin/env bash
# Creates the two Microsoft Entra app registrations a pilot needs and prints the
# settings to copy into the host. Run it in Azure Cloud Shell (Bash), signed in
# to the tenant that will hold the pilot users:
#
#   bash azure-entra-setup.sh https://your-app.example.com
#
# It is safe to run again: existing registrations with the same names are reused.
# Nothing here is a secret. See docs/06-commercial-deployment/PILOT_ENTRA_SUPABASE.md.
set -euo pipefail

ORIGIN="${1:?Usage: azure-entra-setup.sh https://your-app.example.com}"
ORIGIN="${ORIGIN%/}"
case "$ORIGIN" in https://*) ;; *) echo "The address must start with https://" >&2; exit 2 ;; esac
API_NAME="${API_NAME:-Delivery Agent API}"
WEB_NAME="${WEB_NAME:-Delivery Agent Web}"
GRAPH="https://graph.microsoft.com/v1.0"
ROLES="system_admin pmo_admin project_manager scrum_master leadership contributor"
uuid() { cat /proc/sys/kernel/random/uuid; }
graph() { az rest --only-show-errors --headers "Content-Type=application/json" "$@"; }

TENANT="$(az account show --query tenantId -o tsv)"
ME="$(az ad signed-in-user show --query id -o tsv)"

# --- API registration: one scope, one app role per product role, v2.0 tokens ---
API_APP="$(az ad app list --display-name "$API_NAME" --query "[0].appId" -o tsv)"
if [ -z "$API_APP" ]; then
  role_items=""
  for role in $ROLES; do
    role_items="$role_items{\"allowedMemberTypes\":[\"User\"],\"description\":\"$role in the delivery agent\",\"displayName\":\"$role\",\"isEnabled\":true,\"value\":\"$role\",\"id\":\"$(uuid)\"},"
  done
  echo "[${role_items%,}]" > /tmp/pdaa-roles.json
  API_APP="$(az ad app create --only-show-errors --display-name "$API_NAME" \
    --sign-in-audience AzureADMyOrg --app-roles @/tmp/pdaa-roles.json --query appId -o tsv)"
  echo "Created \"$API_NAME\""
else
  echo "Reusing \"$API_NAME\""
fi
API_OBJ="$(az ad app show --id "$API_APP" --query id -o tsv)"
SCOPE_ID="$(az ad app show --id "$API_APP" --query "api.oauth2PermissionScopes[?value=='access'].id | [0]" -o tsv)"
if [ -z "$SCOPE_ID" ]; then
  SCOPE_ID="$(uuid)"
  graph --method PATCH --uri "$GRAPH/applications/$API_OBJ" --body "{
    \"identifierUris\": [\"api://$API_APP\"],
    \"api\": {
      \"requestedAccessTokenVersion\": 2,
      \"oauth2PermissionScopes\": [{
        \"id\": \"$SCOPE_ID\", \"type\": \"User\", \"isEnabled\": true, \"value\": \"access\",
        \"adminConsentDisplayName\": \"Use the delivery agent\",
        \"adminConsentDescription\": \"Lets the web application call the delivery agent API as the signed-in person.\",
        \"userConsentDisplayName\": \"Use the delivery agent\",
        \"userConsentDescription\": \"Lets the web application call the delivery agent API for you.\"
      }]
    }
  }" > /dev/null
fi
API_SP="$(az ad sp list --filter "appId eq '$API_APP'" --query "[0].id" -o tsv)"
[ -n "$API_SP" ] || API_SP="$(az ad sp create --only-show-errors --id "$API_APP" --query id -o tsv)"

# --- Web registration: single-page application that may call the API ---
WEB_APP="$(az ad app list --display-name "$WEB_NAME" --query "[0].appId" -o tsv)"
if [ -z "$WEB_APP" ]; then
  WEB_APP="$(az ad app create --only-show-errors --display-name "$WEB_NAME" \
    --sign-in-audience AzureADMyOrg --query appId -o tsv)"
  echo "Created \"$WEB_NAME\""
else
  echo "Reusing \"$WEB_NAME\""
fi
WEB_OBJ="$(az ad app show --id "$WEB_APP" --query id -o tsv)"
graph --method PATCH --uri "$GRAPH/applications/$WEB_OBJ" --body "{
  \"spa\": { \"redirectUris\": [\"$ORIGIN/auth/callback\"] },
  \"requiredResourceAccess\": [{
    \"resourceAppId\": \"$API_APP\",
    \"resourceAccess\": [{ \"id\": \"$SCOPE_ID\", \"type\": \"Scope\" }]
  }]
}" > /dev/null
WEB_SP="$(az ad sp list --filter "appId eq '$WEB_APP'" --query "[0].id" -o tsv)"
[ -n "$WEB_SP" ] || WEB_SP="$(az ad sp create --only-show-errors --id "$WEB_APP" --query id -o tsv)"

# Consent for everyone in the tenant, so people are not asked one by one.
if [ -z "$(graph --method GET --uri "$GRAPH/oauth2PermissionGrants?\$filter=clientId eq '$WEB_SP' and resourceId eq '$API_SP'" --query "value[0].id" -o tsv)" ]; then
  graph --method POST --uri "$GRAPH/oauth2PermissionGrants" --body "{
    \"clientId\": \"$WEB_SP\", \"consentType\": \"AllPrincipals\", \"resourceId\": \"$API_SP\", \"scope\": \"access\"
  }" > /dev/null
fi

# --- The person running this becomes the first administrator ---
for role in system_admin pmo_admin; do
  role_id="$(az ad app show --id "$API_APP" --query "appRoles[?value=='$role'].id | [0]" -o tsv)"
  graph --method POST --uri "$GRAPH/servicePrincipals/$API_SP/appRoleAssignedTo" --body "{
    \"principalId\": \"$ME\", \"resourceId\": \"$API_SP\", \"appRoleId\": \"$role_id\"
  }" > /dev/null 2>&1 || true
done

role_map=""
for role in $ROLES; do role_map="$role_map\"$role\":[\"$role\"],"; done

cat <<EOF

===== Settings for the host (none of these is a secret) =====
APP_ORIGIN=$ORIGIN
OIDC_ISSUER=https://login.microsoftonline.com/$TENANT/v2.0
OIDC_JWKS_URI=https://login.microsoftonline.com/$TENANT/discovery/v2.0/keys
OIDC_CLIENT_ID=$WEB_APP
OIDC_AUDIENCE=$API_APP
OIDC_SCOPE=openid profile api://$API_APP/access
OIDC_SUBJECT_CLAIM=oid
OIDC_GROUPS_CLAIM=roles
OIDC_GROUP_ROLE_MAP={${role_map%,}}
PILOT_ROLE_MAP={"sub:$ME":["system_admin","pmo_admin"]}
=============================================================
First administrator: object ID $ME (system_admin and pmo_admin).
Give other people a role under Enterprise applications > "$API_NAME" > Users and groups.
EOF
