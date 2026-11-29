import {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  GoogleAuthProvider,
  signInWithPopup,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { auth } from "./firebase.js";
import { normalizeZAPhone } from "../utils/helpers.js";

let verifier;

export async function sendOtp(rawPhone) {
  const phone = normalizeZAPhone(rawPhone);
  if (!phone) throw new Error("Enter a valid South African number, like 071 234 5678.");
  if (!verifier) {
    verifier = new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
  }
  try {
    return await signInWithPhoneNumber(auth, phone, verifier);
  } catch (e) {
    verifier?.clear();
    verifier = undefined;
    throw e;
  }
}

export const confirmOtp = (confirmation, code) => confirmation.confirm(code);
export const googleSignIn = () => signInWithPopup(auth, new GoogleAuthProvider());
export const emailSignUp = (email, password) => createUserWithEmailAndPassword(auth, email, password);
export const emailSignIn = (email, password) => signInWithEmailAndPassword(auth, email, password);
export const logout = () => signOut(auth);

const ERRORS = {
  "auth/invalid-credential": "Email or password is wrong. Check both and try again.",
  "auth/user-not-found": "No account with that email. Create one instead.",
  "auth/wrong-password": "Email or password is wrong. Check both and try again.",
  "auth/invalid-email": "That email address isn't valid.",
  "auth/email-already-in-use": "That email already has an account. Log in instead.",
  "auth/weak-password": "Use a password with at least 6 characters.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/invalid-verification-code": "That code is wrong. Check the SMS and try again.",
  "auth/code-expired": "That code expired. Request a new one.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
  "auth/invalid-phone-number": "That phone number isn't valid. Check it and try again.",
  "auth/popup-closed-by-user": "Google sign-in was closed. Try again.",
  "auth/popup-blocked": "Your browser blocked the Google window. Allow pop-ups for this site and try again.",
  "auth/network-request-failed": "No connection. Check your signal and try again.",
  // Setup problems: these mean Firebase or Vercel isn't configured yet, not that you did something wrong
  "auth/operation-not-allowed": "This sign-in method isn't switched on. In Firebase, open Authentication, then Sign-in method, and enable it (Email/Password, Google or Phone).",
  "auth/unauthorized-domain": "This website isn't allowed to sign in yet. In Firebase, open Authentication, then Settings, then Authorized domains, and add this site's address.",
  "auth/invalid-api-key": "The Firebase API key in Vercel is wrong. Check VITE_FIREBASE_API_KEY, then redeploy.",
  "auth/api-key-not-valid.-please-pass-a-valid-api-key.": "The Firebase API key in Vercel is wrong. Check VITE_FIREBASE_API_KEY, then redeploy.",
  "auth/captcha-check-failed": "The phone check failed. Refresh the page and try again. This site's address must be in Firebase Authorized domains.",
  "auth/invalid-app-credential": "The phone check failed. Refresh the page and try again. This site's address must be in Firebase Authorized domains.",
  "auth/quota-exceeded": "Too many text messages were sent today. Try again later, or use email.",
  "auth/billing-not-enabled": "Phone login for real numbers needs the Firebase Blaze plan. Use email or Google, or add a test phone number in Firebase.",
};
export const friendlyError = (e) => ERRORS[e?.code] || (e?.message ? `${e.message}` : "Something went wrong. Try again.");
