// ─────────────────────────────────────────────────────────────
//  Paste your Firebase web-app config here (see README.md, step 4).
//  These values are not secret: access is controlled by the login
//  and by the Firestore security rules in firestore.rules.
// ─────────────────────────────────────────────────────────────
export const firebaseConfig = {
  apiKey: "AIzaSyCaDY_OsBHaSRyvmoeJiQeSrRppabuQaV4",
  authDomain: "iq-drive.firebaseapp.com",
  projectId: "iq-drive",
  storageBucket: "iq-drive.firebasestorage.app",
  messagingSenderId: "150291893659",
  appId: "1:150291893659:web:d2e26b6001a8d56f87a53e",
};

// People sign in with a plain username (e.g. "team").
// Behind the scenes it becomes "team@iq-drive.app", which is the
// email you create in Firebase → Authentication → Users.
export const LOGIN_DOMAIN = "iq-drive.app";
