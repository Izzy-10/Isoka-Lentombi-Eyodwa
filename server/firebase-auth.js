import { getFirebaseAdminAuth } from "./firebase-admin.js";
import { ApiError } from "./http.js";

export async function requireFirebaseUser(req) {
  const authorization = req.headers.authorization || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new ApiError(401, "Please sign in again.");

  let decodedToken;
  try {
    decodedToken = await getFirebaseAdminAuth().verifyIdToken(match[1]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(401, "Your session is invalid or has expired. Please sign in again.");
  }

  const now = Math.floor(Date.now() / 1000);
  if (
    typeof decodedToken.uid !== "string" ||
    decodedToken.uid.length === 0 ||
    decodedToken.uid.length > 128 ||
    typeof decodedToken.auth_time !== "number" ||
    decodedToken.auth_time > now + 60
  ) {
    throw new ApiError(401, "Your session is invalid or has expired. Please sign in again.");
  }

  return decodedToken.uid;
}
