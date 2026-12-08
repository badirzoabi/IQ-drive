// ─────────────────────────────────────────────────────────────
//  Paste your Firebase web-app config here (see README.md, step 4).
//  These values are not secret: access is controlled by the login
//  and by the Firestore security rules in firestore.rules.
// ─────────────────────────────────────────────────────────────
export const firebaseConfig = {
  apiKey: "PASTE_HERE",
  authDomain: "PASTE_HERE.firebaseapp.com",
  projectId: "PASTE_HERE",
  appId: "PASTE_HERE",
};

// People sign in with a plain username (e.g. "team").
// Behind the scenes it becomes "team@iq-drive.app", which is the
// email you create in Firebase → Authentication → Users.
export const LOGIN_DOMAIN = "iq-drive.app";
