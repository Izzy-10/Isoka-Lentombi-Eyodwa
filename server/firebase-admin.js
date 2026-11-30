import { cert, getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { ApiError } from "./http.js";

function createServiceAccount() {
  const value = process.env.GCP_SERVICE_ACCOUNT;
  if (!value) {
    throw new ApiError(503, "Firebase Admin is not configured for this deployment.");
  }

  try {
    const serviceAccount = JSON.parse(value);
    if (
      typeof serviceAccount.project_id !== "string" ||
      typeof serviceAccount.client_email !== "string" ||
      typeof serviceAccount.private_key !== "string"
    ) {
      throw new Error("Missing service account fields");
    }

    return {
      projectId: serviceAccount.project_id,
      clientEmail: serviceAccount.client_email,
      privateKey: serviceAccount.private_key.replace(/\\n/g, "\n"),
    };
  } catch {
    throw new ApiError(503, "Firebase Admin service account configuration is invalid.");
  }
}

export function getFirebaseAdminAuth() {
  const serviceAccount = createServiceAccount();
  const app = getApps().length
    ? getApp()
    : initializeApp({
        credential: cert(serviceAccount),
        projectId: serviceAccount.projectId,
      });
  return getAuth(app);
}
