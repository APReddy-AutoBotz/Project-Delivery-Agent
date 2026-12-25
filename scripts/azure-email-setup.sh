#!/usr/bin/env bash
# Creates what a pilot needs to send update-request email from Azure
# Communication Services, and prints the mail settings for the host. Run it in
# Azure Cloud Shell (Bash), signed in to the subscription that will pay for it:
#
#   bash azure-email-setup.sh
#
# It is safe to run again: existing resources with the same names are reused.
# It creates no password. The mail password is a client secret that the owner
# adds to the "Delivery Agent Mail" app registration and pastes into the host.
# Email is pay-as-you-go; the Azure-provided sender domain is for testing only.
set -euo pipefail

GROUP="${GROUP:-delivery-agent-pilot}"
REGION="${REGION:-centralindia}"
DATA_LOCATION="${DATA_LOCATION:-India}"
APP_NAME="${APP_NAME:-Delivery Agent Mail}"
SMTP_NAME="${SMTP_NAME:-delivery-agent-pilot}"
# Azure refuses an SMTP username equal to the name of the resource that holds it.
SMTP_RESOURCE="${SMTP_RESOURCE:-pilot-mail}"

az config set extension.use_dynamic_install=yes_without_prompt --only-show-errors >/dev/null
az extension add --name communication --upgrade --only-show-errors >/dev/null
SUBSCRIPTION="$(az account show --query id -o tsv)"
TENANT="$(az account show --query tenantId -o tsv)"
SUFFIX="${SUBSCRIPTION%%-*}"
SERVICE="${SERVICE:-delivery-agent-pilot-$SUFFIX}"
EMAIL="${EMAIL:-delivery-agent-pilot-email-$SUFFIX}"

echo "Registering the Communication resource provider (can take a minute)..."
az provider register --namespace Microsoft.Communication --wait --only-show-errors

az group show --name "$GROUP" --only-show-errors >/dev/null 2>&1 ||
  az group create --name "$GROUP" --location "$REGION" --only-show-errors >/dev/null
echo "Resource group: $GROUP"

az communication show --name "$SERVICE" --resource-group "$GROUP" --only-show-errors >/dev/null 2>&1 ||
  az communication create --name "$SERVICE" --resource-group "$GROUP" --location global \
    --data-location "$DATA_LOCATION" --only-show-errors >/dev/null
SERVICE_ID="$(az communication show --name "$SERVICE" --resource-group "$GROUP" --query id -o tsv)"
echo "Communication service: $SERVICE"

az communication email show --name "$EMAIL" --resource-group "$GROUP" --only-show-errors >/dev/null 2>&1 ||
  az communication email create --name "$EMAIL" --resource-group "$GROUP" --location global \
    --data-location "$DATA_LOCATION" --only-show-errors >/dev/null
echo "Email service: $EMAIL"

az communication email domain show --domain-name AzureManagedDomain --email-service-name "$EMAIL" \
  --resource-group "$GROUP" --only-show-errors >/dev/null 2>&1 ||
  az communication email domain create --domain-name AzureManagedDomain --email-service-name "$EMAIL" \
    --resource-group "$GROUP" --location global --domain-management AzureManaged --only-show-errors >/dev/null
DOMAIN_ID="$(az communication email domain show --domain-name AzureManagedDomain --email-service-name "$EMAIL" \
  --resource-group "$GROUP" --query id -o tsv)"
SENDER_DOMAIN="$(az communication email domain show --domain-name AzureManagedDomain --email-service-name "$EMAIL" \
  --resource-group "$GROUP" --query mailFromSenderDomain -o tsv)"
echo "Sender domain: $SENDER_DOMAIN"

az communication update --name "$SERVICE" --resource-group "$GROUP" --linked-domains "$DOMAIN_ID" \
  --only-show-errors >/dev/null
echo "Linked the sender domain to the communication service"

APP="$(az ad app list --display-name "$APP_NAME" --query "[0].appId" -o tsv)"
if [ -z "$APP" ]; then
  APP="$(az ad app create --only-show-errors --display-name "$APP_NAME" --sign-in-audience AzureADMyOrg --query appId -o tsv)"
  echo "Created \"$APP_NAME\""
else
  echo "Reusing \"$APP_NAME\""
fi
PRINCIPAL="$(az ad sp show --id "$APP" --query id -o tsv 2>/dev/null || true)"
[ -n "$PRINCIPAL" ] || PRINCIPAL="$(az ad sp create --id "$APP" --only-show-errors --query id -o tsv)"

# The mail app may send through this one communication service and nothing else.
assigned=""
for attempt in 1 2 3 4 5 6; do
  if az role assignment create --assignee-object-id "$PRINCIPAL" --assignee-principal-type ServicePrincipal \
      --role "Communication and Email Service Owner" --scope "$SERVICE_ID" --only-show-errors >/dev/null 2>&1; then
    assigned=yes; break
  fi
  sleep 10
done
[ -n "$assigned" ] || { echo "Could not give \"$APP_NAME\" access to $SERVICE. Run the script again in a minute." >&2; exit 1; }
echo "Gave \"$APP_NAME\" access to $SERVICE"

# The role can take a minute to reach the mail service, so try a few times.
created=""
for attempt in 1 2 3 4 5 6; do
  if az communication smtp-username create --comm-service-name "$SERVICE" --resource-group "$GROUP" \
      --smtp-username "$SMTP_RESOURCE" --username "$SMTP_NAME" --entra-application-id "$APP" --tenant-id "$TENANT" \
      --only-show-errors >/dev/null 2>/tmp/pdaa-smtp-error.txt; then
    created=yes; break
  fi
  sleep 15
done
[ -n "$created" ] || { echo "Could not create the SMTP username:" >&2; tail -3 /tmp/pdaa-smtp-error.txt >&2; exit 1; }

cat <<EOF

Mail settings for the host
--------------------------
SMTP host:      smtp.azurecomm.net
SMTP port:      587 (STARTTLS)
SMTP username:  $SMTP_NAME
From address:   DoNotReply@$SENDER_DOMAIN
SMTP password:  a client secret of "$APP_NAME" (application $APP)

To make the password: Azure portal > Microsoft Entra ID > App registrations >
"$APP_NAME" > Certificates & secrets > New client secret. Copy its Value once
and paste it straight into the host's settings. Do not put it in a file or chat.

Limits on this Azure-provided sender domain: 5 emails a minute, 10 an hour.
EOF
