// Data layer. Both backends expose the same functions, so the UI never cares which is active.
import { firebaseConfig, SDK } from './firebase-config.js';

export const isDemo = firebaseConfig.apiKey === 'YOUR_API_KEY';
export const store = isDemo ? demoStore() : await firebaseStore();

/* ---------------- FIRESTORE BACKEND ---------------- */
async function firebaseStore() {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore.js`)
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  const db = F.getFirestore(app);
  let userCb = () => {}, stopProfile = null, signingUp = false;

  function follow(user) {
    stopProfile?.(); stopProfile = null;
    if (!user) return userCb(null);
    stopProfile = F.onSnapshot(F.doc(db, 'users', user.uid), snap => {
      if (snap.exists()) userCb({ ...snap.data(), id: user.uid });
      else if (!snap.metadata.fromCache) A.signOut(auth); // profile removed by admin
    }, err => { console.error(err); userCb(null); });
  }

  return {
    app,
    onUser(cb) { userCb = cb; A.onAuthStateChanged(auth, u => { if (!signingUp) follow(u); }); },
    async signUp({ email, password, role, adminCode, ...info }) {
      signingUp = true;
      let cred;
      try {
        cred = await A.createUserWithEmailAndPassword(auth, email, password);
        const profile = { ...info, email: cred.user.email, role, roomId: null, createdAt: Date.now() };
        if (role === 'admin') profile.adminCode = adminCode; // checked by firestore.rules
        await F.setDoc(F.doc(db, 'users', cred.user.uid), profile);
      } catch (e) {
        if (cred) await A.deleteUser(cred.user);
        if (e.code === 'permission-denied') throw new Error(role === 'admin' ? 'Wrong admin invite code.' : 'Sign-up blocked. Check your Firestore rules.');
        throw e;
      } finally { signingUp = false; }
      follow(cred.user);
    },
    signIn: (email, password) => A.signInWithEmailAndPassword(auth, email, password),
    signOut: () => A.signOut(auth),
    resetPassword: email => A.sendPasswordResetEmail(auth, email),
    watch(name, uid, cb, onError) {
      const ref = F.collection(db, name);
      const q = uid ? F.query(ref, F.where('uid', '==', uid)) : ref;
      return F.onSnapshot(q, s => cb(s.docs.map(d => ({ ...d.data(), id: d.id }))), onError);
    },
    add: (name, data) => F.addDoc(F.collection(db, name), data),
    update: (name, id, data) => F.updateDoc(F.doc(db, name, id), data),
    remove: (name, id) => F.deleteDoc(F.doc(db, name, id)),
    createRoom: room => F.runTransaction(db, async t => {
      const ref = F.doc(db, 'rooms', room.number);
      if ((await t.get(ref)).exists()) throw new Error('That room number already exists.');
      t.set(ref, room);
    }),
    // Transaction: two admins can never overfill a room. roomId = null vacates.
    allocate: (uid, roomId) => F.runTransaction(db, async t => {
      const userRef = F.doc(db, 'users', uid);
      const user = (await t.get(userRef)).data();
      if (user.roomId === roomId) return;
      const oldRef = user.roomId ? F.doc(db, 'rooms', user.roomId) : null;
      const newRef = roomId ? F.doc(db, 'rooms', roomId) : null;
      const oldRoom = oldRef ? (await t.get(oldRef)).data() : null;
      const newRoom = newRef ? (await t.get(newRef)).data() : null;
      if (newRef && (!newRoom || newRoom.status !== 'active' || newRoom.occupants.length >= newRoom.capacity))
        throw new Error('That room is not available.');
      if (oldRoom) t.update(oldRef, { occupants: oldRoom.occupants.filter(o => o.uid !== uid) });
      if (newRoom) t.update(newRef, { occupants: [...newRoom.occupants, { uid, name: user.name }] });
      t.update(userRef, { roomId });
    })
  };
}

/* ---------------- DEMO BACKEND (localStorage, for trying the UI only) ---------------- */
function demoStore() {
  const KEY = 'hostelhub-demo-v1';
  const uid = () => Math.random().toString(36).slice(2, 10);
  const seed = () => ({
    session: null,
    users: [
      { id: 'a1', name: 'Warden Admin', email: 'admin@demo.com', password: 'admin123', role: 'admin', phone: '9000000001', roomId: null },
      { id: 's1', name: 'Arun Kumar', email: 'student@demo.com', password: 'student123', role: 'student', phone: '9000000002', course: 'B.Tech CSE', year: '2', roomId: '101' },
      { id: 's2', name: 'Priya S', email: 'priya@demo.com', password: 'priya123', role: 'student', phone: '9000000003', course: 'B.Sc Maths', year: '1', roomId: null }
    ],
    rooms: [
      { id: '101', number: '101', floor: '1', type: 'Non-AC', capacity: 3, status: 'active', occupants: [{ uid: 's1', name: 'Arun Kumar' }] },
      { id: '102', number: '102', floor: '1', type: 'AC', capacity: 2, status: 'active', occupants: [] },
      { id: '201', number: '201', floor: '2', type: 'Non-AC', capacity: 4, status: 'maintenance', occupants: [] }
    ],
    complaints: [{ id: 'c1', uid: 's1', name: 'Arun Kumar', room: '101', category: 'Electrical', priority: 'High', title: 'Fan not working', description: 'Ceiling fan stopped yesterday.', status: 'In Progress', reply: 'Electrician assigned.', createdAt: Date.now() - 86400000 }],
    leaves: [],
    notices: [{ id: 'n1', title: 'Welcome to HostelHub', body: 'Gate closes at 9:30 PM. Mess timings: 7:30, 12:30 and 7:30.', priority: 'Important', author: 'Warden Admin', createdAt: Date.now() }]
  });
  let data;
  try { data = JSON.parse(localStorage.getItem(KEY)); } catch {}
  data ||= seed();
  let userCb = () => {};
  const watchers = new Set();
  const me = () => data.users.find(u => u.id === data.session) || null;
  const push = w => {
    let rows = data[w.name];
    if (w.uid) rows = rows.filter(r => r.uid === w.uid);
    w.cb(structuredClone(rows));
  };
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
    userCb(me() && structuredClone(me()));
    watchers.forEach(push);
  };
  const find = (name, id) => data[name].find(r => r.id === id);

  return {
    onUser(cb) { userCb = cb; cb(me() && structuredClone(me())); },
    async signUp({ role, adminCode, ...info }) {
      if (data.users.some(u => u.email === info.email)) throw new Error('Email already registered.');
      if (role === 'admin' && adminCode !== 'HOSTEL2026') throw new Error('Wrong admin invite code (demo code: HOSTEL2026).');
      const id = uid();
      data.users.push({ ...info, id, role, roomId: null, createdAt: Date.now() });
      data.session = id; save();
    },
    async signIn(email, password) {
      const u = data.users.find(x => x.email === email && x.password === password);
      if (!u) throw new Error('Invalid email or password.');
      data.session = u.id; save();
    },
    async signOut() { data.session = null; watchers.clear(); save(); },
    async resetPassword() { throw new Error('Password reset works once Firebase is connected.'); },
    watch(name, filter, cb) {
      const w = { name: name, uid: filter, cb };
      watchers.add(w); push(w);
      return () => watchers.delete(w);
    },
    async add(name, row) { data[name].push({ ...row, id: uid() }); save(); },
    async update(name, id, patch) { Object.assign(find(name, id), patch); save(); },
    async remove(name, id) { data[name] = data[name].filter(r => r.id !== id); save(); },
    async createRoom(room) {
      if (find('rooms', room.number)) throw new Error('That room number already exists.');
      data.rooms.push({ ...room, id: room.number }); save();
    },
    async allocate(userId, roomId) {
      const user = find('users', userId), room = roomId && find('rooms', roomId);
      if (user.roomId === roomId) return;
      if (roomId && (!room || room.status !== 'active' || room.occupants.length >= room.capacity)) throw new Error('That room is not available.');
      const old = user.roomId && find('rooms', user.roomId);
      if (old) old.occupants = old.occupants.filter(o => o.uid !== userId);
      if (room) room.occupants.push({ uid: userId, name: user.name });
      user.roomId = roomId; save();
    }
  };
}
