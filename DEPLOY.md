# Cloud Run Deployment Guide

Two services deployed separately:
- **api-server** → Node.js backend, min 1 instance, WebSocket + session affinity
- **english-tutor** → nginx serving the React build, scales to zero

---

## Variables used throughout this guide

Set these in your shell before running any commands:

```bash
export GCP_PROJECT_ID="your-gcp-project-id"
export REGION="us-central1"
export AR_REPO="coach-aria"                        # Artifact Registry repo name
export API_IMAGE="$REGION-docker.pkg.dev/$GCP_PROJECT_ID/$AR_REPO/api-server"
export WEB_IMAGE="$REGION-docker.pkg.dev/$GCP_PROJECT_ID/$AR_REPO/english-tutor"
```

---

## Step 1 — Install the gcloud CLI

### Windows
Download and run the installer:
https://dl.google.com/dl/cloudsdk/channels/rapid/GoogleCloudSDKInstaller.exe

Or via PowerShell:
```powershell
(New-Object Net.WebClient).DownloadFile("https://dl.google.com/dl/cloudsdk/channels/rapid/GoogleCloudSDKInstaller.exe", "$env:Temp\GoogleCloudSDKInstaller.exe")
& $env:Temp\GoogleCloudSDKInstaller.exe
```

Then restart your terminal so `gcloud` is on PATH.

### macOS
```bash
brew install --cask google-cloud-sdk
```

### Linux
```bash
curl https://sdk.cloud.google.com | bash
exec -l $SHELL
```

---

## Step 2 — Authenticate and configure gcloud

```bash
gcloud auth login
gcloud config set project $GCP_PROJECT_ID
gcloud config set run/region $REGION
```

Verify:
```bash
gcloud config list
```

---

## Step 3 — Enable required GCP APIs

```bash
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  cloudbuild.googleapis.com
```

This takes ~1 minute. Wait for it to complete.

---

## Step 4 — Create Artifact Registry repository

```bash
gcloud artifacts repositories create $AR_REPO \
  --repository-format=docker \
  --location=$REGION \
  --description="Coach Aria container images"
```

Authenticate Docker to push to it:
```bash
gcloud auth configure-docker $REGION-docker.pkg.dev
```

---

## Step 5 — Store secrets in Secret Manager

Create the three secrets. Replace the values with your actual credentials.

```bash
# Gemini API key
echo -n "AIzaSy..." | gcloud secrets create GEMINI_API_KEY \
  --data-file=- --replication-policy=automatic

# Neon PostgreSQL connection string
echo -n "postgresql://..." | gcloud secrets create DATABASE_URL \
  --data-file=- --replication-policy=automatic

# JWT signing secret
echo -n "your-jwt-secret" | gcloud secrets create JWT_SECRET \
  --data-file=- --replication-policy=automatic
```

Verify all three exist:
```bash
gcloud secrets list
```

Grant the Cloud Run service account access to read the secrets:
```bash
# Get the project number
PROJECT_NUMBER=$(gcloud projects describe $GCP_PROJECT_ID --format="value(projectNumber)")
SA="$PROJECT_NUMBER-compute@developer.gserviceaccount.com"

gcloud secrets add-iam-policy-binding GEMINI_API_KEY \
  --member="serviceAccount:$SA" --role="roles/secretmanager.secretAccessor"

gcloud secrets add-iam-policy-binding DATABASE_URL \
  --member="serviceAccount:$SA" --role="roles/secretmanager.secretAccessor"

gcloud secrets add-iam-policy-binding JWT_SECRET \
  --member="serviceAccount:$SA" --role="roles/secretmanager.secretAccessor"
```

---

## Step 6 — Build and push the API server image

Run from the **repository root**:

```bash
docker build \
  -f artifacts/api-server/Dockerfile \
  -t $API_IMAGE:latest \
  .

docker push $API_IMAGE:latest
```

---

## Step 7 — Deploy the API server to Cloud Run

```bash
gcloud run deploy api-server \
  --image=$API_IMAGE:latest \
  --platform=managed \
  --region=$REGION \
  --port=8080 \
  --min-instances=1 \
  --max-instances=10 \
  --memory=512Mi \
  --cpu=1 \
  --timeout=3600 \
  --session-affinity \
  --set-secrets="GEMINI_API_KEY=GEMINI_API_KEY:latest,DATABASE_URL=DATABASE_URL:latest,JWT_SECRET=JWT_SECRET:latest" \
  --set-env-vars="NODE_ENV=production" \
  --allow-unauthenticated
```

Key flags explained:
- `--min-instances=1` — keeps one instance warm so WebSocket sessions are never dropped on scale-to-zero
- `--session-affinity` — routes a client's WebSocket connection to the same instance for the duration of the session (required for the Gemini Live relay)
- `--timeout=3600` — 1-hour request timeout (default 300s would kill long sessions)
- `--set-secrets` — secrets injected as environment variables from Secret Manager

After deploy completes, get the URL:
```bash
export API_URL=$(gcloud run services describe api-server \
  --region=$REGION --format="value(status.url)")
echo "API URL: $API_URL"
```

---

## Step 8 — Verify the API server is healthy

```bash
curl $API_URL/api/health
```

Expected response: `{"status":"ok"}` (or similar). If you get a 200, the server is up and connected to the database.

---

## Step 9 — Build and push the frontend image

The API URL from Step 7 is baked into the JS bundle at build time via `VITE_API_URL`.

```bash
docker build \
  -f artifacts/english-tutor/Dockerfile \
  --build-arg VITE_API_URL=$API_URL \
  -t $WEB_IMAGE:latest \
  .

docker push $WEB_IMAGE:latest
```

---

## Step 10 — Deploy the frontend to Cloud Run

```bash
gcloud run deploy english-tutor \
  --image=$WEB_IMAGE:latest \
  --platform=managed \
  --region=$REGION \
  --port=8080 \
  --min-instances=0 \
  --max-instances=5 \
  --memory=256Mi \
  --cpu=1 \
  --allow-unauthenticated
```

Get the frontend URL:
```bash
export WEB_URL=$(gcloud run services describe english-tutor \
  --region=$REGION --format="value(status.url)")
echo "Frontend URL: $WEB_URL"
```

---

## Step 11 — Verify everything works

**Check frontend loads:**
Open `$WEB_URL` in a browser. You should see the login/register screen.

**Check WebSocket works:**
1. Register an account
2. Start a session — you should hear Aria's greeting within a few seconds
3. If audio plays, WebSockets are working correctly

**Check session affinity is active:**
```bash
gcloud run services describe api-server \
  --region=$REGION \
  --format="value(spec.template.metadata.annotations)"
```
Look for `run.googleapis.com/sessionAffinity: "true"`.

**Tail live logs during a session:**
```bash
gcloud run services logs tail api-server --region=$REGION
```

---

## Redeploying after code changes

### Backend change:
```bash
docker build -f artifacts/api-server/Dockerfile -t $API_IMAGE:latest . && \
docker push $API_IMAGE:latest && \
gcloud run deploy api-server --image=$API_IMAGE:latest --region=$REGION
```

### Frontend change (no API URL change):
```bash
docker build -f artifacts/english-tutor/Dockerfile \
  --build-arg VITE_API_URL=$API_URL \
  -t $WEB_IMAGE:latest . && \
docker push $WEB_IMAGE:latest && \
gcloud run deploy english-tutor --image=$WEB_IMAGE:latest --region=$REGION
```

### If the API URL changes (new deployment):
Rebuild and redeploy both — the frontend bundle has the old API URL baked in.

---

## Useful commands

```bash
# List all Cloud Run services
gcloud run services list --region=$REGION

# View service details
gcloud run services describe api-server --region=$REGION

# View recent logs
gcloud logging read "resource.type=cloud_run_revision AND resource.labels.service_name=api-server" \
  --limit=50 --format="table(timestamp,textPayload)"

# Update a secret value
echo -n "new-value" | gcloud secrets versions add GEMINI_API_KEY --data-file=-

# Delete a service
gcloud run services delete api-server --region=$REGION
```
