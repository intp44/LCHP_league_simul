// Firebase 초기화 + 익명 로그인 + 서버 시간 보정
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth,
  connectAuthEmulator,
  signInAnonymously,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getDatabase, connectDatabaseEmulator, ref, onValue } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

export {
  ref,
  get,
  set,
  update,
  push,
  remove,
  onValue,
  onChildAdded,
  onDisconnect,
  serverTimestamp,
  query,
  limitToLast,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

let offset = 0;
let connected = false;
const connListeners = [];

/**
 * @param {object} config firebase-config.js 의 값
 * @param {{isolated:boolean}} opts isolated=true 이면 탭마다 다른 익명 계정(로컬 테스트용)
 */
export async function initFirebase(config, { isolated = false } = {}) {
  const app = initializeApp(config);
  const auth = getAuth(app);
  // 로컬 에뮬레이터 모드 (README '에뮬레이터로 테스트' 참고)
  const emuHost = config.emulatorHost;
  if (emuHost) connectAuthEmulator(auth, `http://${emuHost}:9099`, { disableWarnings: true });
  await setPersistence(auth, isolated ? browserSessionPersistence : browserLocalPersistence);
  let user = await new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });
  if (!user) user = (await signInAnonymously(auth)).user;

  const db = getDatabase(app);
  if (emuHost) connectDatabaseEmulator(db, emuHost, 9000);

  // 서버 시간 보정값: 첫 값을 받을 때까지(최대 3초) 기다린다
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    onValue(ref(db, '.info/serverTimeOffset'), (s) => {
      offset = s.val() || 0;
      clearTimeout(timer);
      resolve();
    });
  });
  onValue(ref(db, '.info/connected'), (s) => {
    connected = s.val() === true;
    connListeners.forEach((fn) => fn(connected));
  });
  return { db, uid: user.uid };
}

/** 모든 기기에서 동일한 "서버 기준 현재 시각(ms)" */
export const serverNow = () => Date.now() + offset;
export const isConnected = () => connected;
export function onConnectionChange(fn) {
  connListeners.push(fn);
  fn(connected);
}
