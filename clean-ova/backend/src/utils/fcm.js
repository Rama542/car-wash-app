import {admin,firebaseConfigured} from '../config/firebase.js';
export async function notify(token,body){if(firebaseConfigured&&token) await admin.messaging().send({token,notification:{title:'Clean Ova',body}});}
